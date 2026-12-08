//! The streamer: one process, no workers, no children.
//!
//! Every request is a future on one runtime: verify the signed link locally,
//! answer from the local byte cache when the file is here, otherwise proxy the
//! Range request to the catalogue API and fill the cache behind the listener's
//! back. `SESSION_SECRET` is shared with the API, so a cache hit never needs
//! the API to decide anything.

mod auth;
mod cache;
mod config;
mod proxy;
mod range;
mod state;

use std::path::Path;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::{
    body::Body,
    extract::{Path as TrackPath, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use serde::Deserialize;
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;

use cache::Cache;
use state::AppState;

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

pub(crate) fn error_response(status: StatusCode, code: &str, message: &str) -> Response {
    (status, Json(json!({ "error": { "code": code, "message": message } }))).into_response()
}

/// Only the three parameters the API signs are read; anything else is ignored.
#[derive(Deserialize)]
struct StreamQuery {
    s: Option<String>,
    exp: Option<String>,
    sig: Option<String>,
}

async fn healthz(State(state): State<Arc<AppState>>) -> Response {
    let (tracks, bytes) = state.cache.stats();
    (
        StatusCode::OK,
        Json(json!({
            "status": "ok",
            "version": env!("CARGO_PKG_VERSION"),
            "cache": {
                "tracks": tracks,
                "bytes": bytes,
                "max_bytes": state.cfg.cache_max_bytes,
            },
        })),
    )
        .into_response()
}

async fn stream(
    State(state): State<Arc<AppState>>,
    TrackPath(track_id): TrackPath<String>,
    Query(query): Query<StreamQuery>,
    headers: HeaderMap,
) -> Response {
    // An id that was never issued must not reach the filesystem or the origin.
    let Some(cached) = state.cache.path_for(&track_id) else {
        return error_response(StatusCode::NOT_FOUND, "not_found", "Track not found.");
    };
    let (Some(sid), Some(exp), Some(sig)) = (query.s, query.exp, query.sig) else {
        return error_response(
            StatusCode::FORBIDDEN,
            "stream_link_invalid",
            auth::LinkError::Malformed.message(),
        );
    };
    if let Err(err) = auth::verify(&state.cfg.session_secret, &track_id, &sid, &exp, &sig, now()) {
        return error_response(StatusCode::FORBIDDEN, "stream_link_invalid", err.message());
    }

    let range_header = headers.get(header::RANGE).and_then(|value| value.to_str().ok());

    // Cache hit: the file's own bytes, no origin involved.
    if let Some(size) = Cache::size_of(&cached) {
        return serve_file(&cached, size, range_header).await;
    }

    // Cache miss: the listener hears the origin's answer at once while the
    // file fills in the background for everyone after them.
    let forwarded = proxy::forward_query(&sid, &exp, &sig);
    proxy::start_fill(&state, &track_id, forwarded.clone());
    proxy::forward(&state, &track_id, &forwarded, range_header).await
}

async fn serve_file(path: &Path, size: u64, range_header: Option<&str>) -> Response {
    let window = match range::parse_range(range_header, size) {
        Ok(window) => window,
        Err(()) => {
            return Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{size}"))
                .header(header::ACCEPT_RANGES, "bytes")
                .body(Body::empty())
                .unwrap_or_else(|_| {
                    error_response(
                        StatusCode::RANGE_NOT_SATISFIABLE,
                        "range_not_satisfiable",
                        "Requested range is outside the file.",
                    )
                });
        }
    };

    let (start, length) = match window {
        Some((from, to)) => (from, to - from + 1),
        None => (0, size),
    };
    let mut file = match tokio::fs::File::open(path).await {
        Ok(file) => file,
        Err(err) => {
            // Evicted between the size check and this open: fail this one
            // request so the next one refills, never serve a short body.
            tracing::warn!(path = %path.display(), error = %err, "cache file vanished");
            return error_response(
                StatusCode::BAD_GATEWAY,
                "upstream_error",
                "Audio is not available right now.",
            );
        }
    };
    if let Err(err) = file.seek(std::io::SeekFrom::Start(start)).await {
        tracing::warn!(error = %err, "seek failed");
        return error_response(
            StatusCode::BAD_GATEWAY,
            "upstream_error",
            "Audio is not available right now.",
        );
    }
    Cache::touch(path);

    let stream = ReaderStream::new(file.take(length));
    let status = if window.is_some() { StatusCode::PARTIAL_CONTENT } else { StatusCode::OK };
    let mut builder = Response::builder().status(status);
    for (name, value) in proxy::file_headers(size, window) {
        builder = builder.header(name, value);
    }
    builder
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| {
            error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal",
                "Could not serve this file.",
            )
        })
}

async fn shutdown_signal() {
    let ctrl_c = async { tokio::signal::ctrl_c().await.expect("install ctrl-c handler") };
    #[cfg(unix)]
    let terminate = async {
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("install SIGTERM handler")
            .recv()
            .await;
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    tracing::info!("shutdown signal received; draining");
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    let cfg = match config::Config::from_env() {
        Ok(cfg) => cfg,
        Err(err) => {
            eprintln!("fatal: {err}");
            std::process::exit(1);
        }
    };
    let port = cfg.port;
    let state = match AppState::new(cfg) {
        Ok(state) => state,
        Err(err) => {
            eprintln!("fatal: {err}");
            std::process::exit(1);
        }
    };

    // Age-then-size trimming, in the background, never on a request path.
    {
        let state = state.clone();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(std::time::Duration::from_secs(300));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                ticker.tick().await;
                let freed = state.cache.trim();
                if freed > 0 {
                    tracing::info!(bytes = freed, "cache trimmed");
                }
            }
        });
    }

    let app = Router::new()
        .route("/healthz", get(healthz))
        .route("/stream/{track_id}", get(stream))
        .with_state(state);

    let listener = match tokio::net::TcpListener::bind(("0.0.0.0", port)).await {
        Ok(listener) => listener,
        Err(err) => {
            eprintln!("fatal: cannot bind 0.0.0.0:{port}: {err}");
            std::process::exit(1);
        }
    };
    tracing::info!(port = port, "streamer listening");
    if let Err(err) = axum::serve(listener, app).with_graceful_shutdown(shutdown_signal()).await {
        eprintln!("fatal: server error: {err}");
        std::process::exit(1);
    }
}
