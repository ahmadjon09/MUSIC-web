//! Talking to the origin: pass a Range request straight through, and fill the
//! local cache in the background by walking the file in origin-sized blocks.

use axum::body::Body;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::Response;
use futures_util::StreamExt;
use tokio::io::AsyncWriteExt;

use crate::cache::Cache;
use crate::state::AppState;

/// Only these parameters are forwarded; anything else in the query is dropped.
pub fn forward_query(sid: &str, exp: &str, sig: &str) -> String {
    format!("s={sid}&exp={exp}&sig={sig}")
}

pub fn origin_url(state: &AppState, track_id: &str, query: &str) -> String {
    format!("{}/api/v1/stream/{}?{}", state.cfg.origin_base, track_id, query)
}

const PASS_THROUGH: [&str; 7] = [
    "content-type",
    "content-length",
    "content-range",
    "accept-ranges",
    "cache-control",
    "x-auralis-chunk-seconds",
    "retry-after",
];

/// Proxy the client's Range request to the origin and stream the answer back.
pub async fn forward(
    state: &AppState,
    track_id: &str,
    query: &str,
    range: Option<&str>,
) -> Response {
    let url = origin_url(state, track_id, query);
    let mut request = state.client.get(&url);
    if let Some(value) = range {
        request = request.header(header::RANGE, value);
    }
    match request.send().await {
        Ok(origin) => {
            let status =
                StatusCode::from_u16(origin.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
            let mut builder = Response::builder().status(status);
            for name in PASS_THROUGH {
                if let Some(value) = origin.headers().get(name) {
                    builder = builder.header(name, value.clone());
                }
            }
            builder
                .header("x-streamer", "miss")
                .body(Body::from_stream(origin.bytes_stream()))
                .unwrap_or_else(|_| {
                    crate::error_response(
                        StatusCode::BAD_GATEWAY,
                        "upstream_error",
                        "Audio is not available right now.",
                    )
                })
        }
        Err(err) => {
            tracing::warn!(track = %track_id, error = %err, "origin unreachable");
            crate::error_response(
                StatusCode::BAD_GATEWAY,
                "upstream_error",
                "Audio is not available right now.",
            )
        }
    }
}

/// Start filling the cache for `track_id` unless a fill is already running.
/// The request that triggered it has already been proxied, so this never
/// delays a listener; a second request for the same track just joins in.
pub fn start_fill(state: &AppState, track_id: &str, query: String) {
    let state = state.clone();
    let track_id = track_id.to_string();
    tokio::spawn(async move {
        {
            let mut fills = state.fills.lock().await;
            if !fills.insert(track_id.clone()) {
                return; // another fill is already running for this track
            }
        }
        let permit = state.fill_slots.clone().acquire_owned().await;
        match permit {
            Ok(_permit) => {
                if let Err(err) = fill(&state, &track_id, &query).await {
                    tracing::warn!(track = %track_id, error = %err, "cache fill failed");
                }
            }
            Err(_) => return,
        }
        state.fills.lock().await.remove(&track_id);
    });
}

/// Pull the whole file from the origin in blocks (the origin caps open-ended
/// ranges, so one request is never the whole file) and commit it locally.
async fn fill(state: &AppState, track_id: &str, query: &str) -> Result<(), String> {
    let Some(final_path) = state.cache.path_for(track_id) else {
        return Err("bad track id".into());
    };
    if Cache::size_of(&final_path).is_some() {
        return Ok(());
    }
    let Some(tmp_path) = state.cache.tmp_for(track_id) else { return Err("bad track id".into()) };

    let url = origin_url(state, track_id, query);
    let mut file = tokio::fs::File::create(&tmp_path)
        .await
        .map_err(|err| format!("create: {err}"))?;
    let mut offset: u64 = 0;

    loop {
        let response = state
            .client
            .get(&url)
            .header(header::RANGE, format!("bytes={offset}-"))
            .send()
            .await
            .map_err(|err| format!("origin: {err}"))?;
        let status = response.status().as_u16();
        let content_type = response
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();
        if !content_type.starts_with("audio/") {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return Err(format!("origin answered {status} with {content_type}"));
        }

        if status == 200 {
            // The origin ignored the range: this body is the whole file.
            write_body(response, &mut file).await?;
            break;
        }
        if status != 206 {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return Err(format!("origin answered {status}"));
        }
        let (start, end, total) = match content_range(response.headers()) {
            Some(bounds) => bounds,
            None => {
                let _ = tokio::fs::remove_file(&tmp_path).await;
                return Err("206 without Content-Range".into());
            }
        };
        if start != offset {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return Err(format!("origin skipped from {offset} to {start}"));
        }
        if total > state.cfg.max_fill_bytes {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return Err(format!("file of {total} bytes is too large to cache"));
        }
        write_body(response, &mut file).await?;
        offset = end + 1;
        if offset >= total {
            break;
        }
    }

    file.flush().await.map_err(|err| format!("flush: {err}"))?;
    drop(file);
    Cache::commit(&tmp_path, &final_path).map_err(|err| format!("commit: {err}"))?;
    let stored = Cache::size_of(&final_path).unwrap_or(offset);
    tracing::info!(track = %track_id, bytes = stored, "cache fill complete");
    Ok(())
}

async fn write_body(
    response: reqwest::Response,
    file: &mut tokio::fs::File,
) -> Result<(), String> {
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|err| format!("body: {err}"))?;
        file.write_all(&chunk).await.map_err(|err| format!("write: {err}"))?;
    }
    Ok(())
}

/// `bytes start-end/total` out of a `Content-Range` header.
fn content_range(headers: &HeaderMap) -> Option<(u64, u64, u64)> {
    let raw = headers.get(header::CONTENT_RANGE)?.to_str().ok()?;
    let rest = raw.strip_prefix("bytes ")?;
    let (range, total) = rest.split_once('/')?;
    let (start, end) = range.split_once('-')?;
    Some((start.parse().ok()?, end.parse().ok()?, total.parse().ok()?))
}

/// Headers a served file always carries.
pub fn file_headers(size: u64, window: Option<(u64, u64)>) -> Vec<(&'static str, HeaderValue)> {
    let (length, content_range) = match window {
        Some((start, end)) => (end - start + 1, Some(format!("bytes {start}-{end}/{size}"))),
        None => (size, None),
    };
    let mut headers = vec![
        (header::CONTENT_TYPE.as_str(), HeaderValue::from_static("audio/mpeg")),
        (header::ACCEPT_RANGES.as_str(), HeaderValue::from_static("bytes")),
        (
            header::CONTENT_LENGTH.as_str(),
            HeaderValue::from_str(&length.to_string()).expect("length is valid"),
        ),
        ("cache-control", HeaderValue::from_static("public, max-age=3600")),
        ("x-streamer", HeaderValue::from_static("hit")),
    ];
    if let Some(value) = content_range {
        headers.push((
            header::CONTENT_RANGE.as_str(),
            HeaderValue::from_str(&value).expect("range is valid"),
        ));
    }
    headers
}
