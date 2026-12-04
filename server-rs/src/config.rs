//! Everything environment-specific, in one immutable object.
//!
//! The names are the same as the ones the Python server used, so a deployment
//! that sets them for one works for the other.

use std::collections::BTreeSet;

/// Everything the server needs to know.
pub struct Settings {
    pub version: String,
    pub environment: String,
    pub port: u16,
    pub database_url: String,
    pub session_secret: String,
    pub session_ttl_seconds: i64,
    pub allowed_origins: Vec<String>,
    pub enforce_origin: bool,
    pub turnstile_secret: String,
    pub require_session: bool,
    pub imgbb_api_key: String,
    pub imgbb_api_url: String,
    pub internal_metrics_token: String,
    pub admin_bootstrap_email: String,
    pub admin_bootstrap_token: String,
    pub rate_session: u32,
    pub rate_ip: u32,
    pub rate_search: u32,
}

impl Settings {
    /// Read the settings from the environment.
    pub fn from_env() -> Settings {
        Settings {
            version: env_string("VERSION", "1.0.0"),
            environment: env_string("ENVIRONMENT", "production"),
            port: env_number("PORT", 7860) as u16,
            database_url: std::env::var("DATABASE_URL").unwrap_or_default(),
            session_secret: env_string("SESSION_SECRET", ""),
            session_ttl_seconds: env_number("SESSION_TTL_SECONDS", 1800),
            allowed_origins: env_list("ALLOWED_ORIGINS"),
            enforce_origin: env_bool("ENFORCE_ORIGIN", true),
            turnstile_secret: env_string("TURNSTILE_SECRET", ""),
            require_session: env_bool("REQUIRE_SESSION", true),
            imgbb_api_key: env_string("IMGBB_API_KEY", ""),
            imgbb_api_url: env_string("IMGBB_API_URL", ""),
            internal_metrics_token: env_string("INTERNAL_METRICS_TOKEN", ""),
            admin_bootstrap_email: env_string("ADMIN_BOOTSTRAP_EMAIL", ""),
            admin_bootstrap_token: env_string("ADMIN_BOOTSTRAP_TOKEN", ""),
            rate_session: env_number("RATE_SESSION", 600) as u32,
            rate_ip: env_number("RATE_IP", 2000) as u32,
            rate_search: env_number("RATE_SEARCH", 120) as u32,
        }
    }

    /// The origins a request may come from.
    pub fn origins(&self) -> BTreeSet<String> {
        if !self.allowed_origins.is_empty() {
            return self.allowed_origins.iter().cloned().collect();
        }
        DEFAULT_ORIGINS.iter().map(|origin| origin.to_string()).collect()
    }

    /// Is this origin one the browser may call from?
    pub fn allows_origin(&self, origin: &str) -> bool {
        self.origins().contains(origin)
    }
}

/// The origins every deployment in this repo is reached from.
pub const DEFAULT_ORIGINS: &[&str] = &[
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:4173",
    "http://127.0.0.1:4173",
    "https://auralis.vebox.uz",
    "https://ahmadjon09-fd33d.hf.space",
];

/// A setting from the environment, or a default.
fn env_string(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string()).trim().to_string()
}

/// A number from the environment, or a default.
fn env_number(name: &str, fallback: i64) -> i64 {
    std::env::var(name).ok().and_then(|value| value.trim().parse().ok()).unwrap_or(fallback)
}

/// A yes or no from the environment, or a default.
fn env_bool(name: &str, fallback: bool) -> bool {
    match std::env::var(name) {
        Ok(value) => matches!(value.trim().to_lowercase().as_str(), "1" | "true" | "yes" | "on"),
        Err(_) => fallback,
    }
}

/// A list from the environment, separated by commas.
fn env_list(name: &str) -> Vec<String> {
    std::env::var(name)
        .unwrap_or_default()
        .split(',')
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .collect()
}
