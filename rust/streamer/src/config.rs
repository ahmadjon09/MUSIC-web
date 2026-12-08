//! Everything read from the environment, once, at startup.

use std::path::PathBuf;

#[derive(Clone, Debug)]
pub struct Config {
    /// Port to bind (Hugging Face sets `PORT`).
    pub port: u16,
    /// Shared with the catalogue API: stream links are HMAC'd with it.
    pub session_secret: String,
    /// Where the catalogue API's `/api/v1/stream` lives.
    pub origin_base: String,
    /// Local byte cache: `<dir>/<track_id>.mp3`.
    pub cache_dir: PathBuf,
    /// Ceiling for the local cache; the oldest files leave first.
    pub cache_max_bytes: u64,
    /// Files untouched for longer than this are dropped.
    pub cache_ttl_seconds: u64,
    /// Refuse to fill a file larger than this (an hour-long mix, or not audio).
    pub max_fill_bytes: u64,
    /// How many cache fills may hit the origin at once.
    pub fill_concurrency: usize,
    /// Connect timeout towards the origin; streaming itself is untimed.
    pub connect_timeout_ms: u64,
}

fn env_str(name: &str, default: &str) -> String {
    std::env::var(name)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| default.to_string())
}

fn env_u64(name: &str, default: u64) -> u64 {
    std::env::var(name).ok().and_then(|v| v.trim().parse().ok()).unwrap_or(default)
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        let session_secret = env_str("SESSION_SECRET", "");
        if session_secret.is_empty() {
            return Err(
                "SESSION_SECRET is not set: stream links cannot be verified without it".to_string(),
            );
        }
        Ok(Self {
            port: env_u64("PORT", 7860) as u16,
            session_secret,
            origin_base: env_str("ORIGIN_BASE", "http://127.0.0.1:7860")
                .trim_end_matches('/')
                .to_string(),
            cache_dir: PathBuf::from(env_str("STREAMER_CACHE_DIR", "./stream-cache")),
            cache_max_bytes: env_u64("STREAMER_CACHE_BYTES", 2_000_000_000),
            cache_ttl_seconds: env_u64("STREAMER_CACHE_TTL_SECONDS", 7 * 86400),
            max_fill_bytes: env_u64("STREAMER_MAX_FILL_BYTES", 90 * 1024 * 1024),
            fill_concurrency: env_u64("STREAMER_FILL_CONCURRENCY", 4).max(1) as usize,
            connect_timeout_ms: env_u64("STREAMER_CONNECT_TIMEOUT_MS", 5_000),
        })
    }
}
