//! Shared process state: configuration, the HTTP client, the cache, and the
//! bookkeeping that keeps one track from being filled twice.

use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::{Mutex, Semaphore};

use crate::cache::Cache;
use crate::config::Config;

#[derive(Clone)]
pub struct AppState {
    pub cfg: Config,
    pub client: reqwest::Client,
    pub cache: Cache,
    /// Track ids with a fill in flight.
    pub fills: Arc<Mutex<HashSet<String>>>,
    /// Upper bound on concurrent fills towards the origin.
    pub fill_slots: Arc<Semaphore>,
}

impl AppState {
    pub fn new(cfg: Config) -> Result<Arc<Self>, String> {
        let cache = Cache::new(
            cfg.cache_dir.clone(),
            cfg.cache_max_bytes,
            cfg.cache_ttl_seconds,
        )
        .map_err(|err| format!("cache directory: {err}"))?;
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_millis(cfg.connect_timeout_ms.max(1_000)))
            .user_agent("streamer/0.1")
            .build()
            .map_err(|err| format!("http client: {err}"))?;
        Ok(Arc::new(Self {
            fill_slots: Arc::new(Semaphore::new(cfg.fill_concurrency)),
            fills: Arc::new(Mutex::new(HashSet::new())),
            cfg,
            client,
            cache,
        }))
    }
}
