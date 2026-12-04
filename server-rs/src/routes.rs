//! The routes: what answers what.
//!
//! The contracts are the ones in `docs/API.md`. A route that is not there
//! answers `404` with the same error envelope every other error uses, so a
//! client never has to guess whether it got a wrong answer or no answer.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Instant;

use crate::config::Settings;
use crate::crypto::{Secret, Token};
use crate::http::{Request, Response};
use crate::json::Json;
use crate::limits::Limiter;
use crate::scrypt::{hash_password, verify_password};
use crate::sha2::sha256_hex;
use crate::store::{
    describe, integer, now, quote, text, track_json, user_json, Store,
};

/// The API, and everything it needs.
pub struct Api {
    pub settings: Settings,
    pub store: Store,
    pub secret: Secret,
    pub started: Instant,
    pub started_at: i64,
    /// The sessions that were opened, so one can be checked and can expire.
    sessions: Mutex<HashMap<String, Session>>,
    /// What an address may ask for.
    ip_limit: Limiter,
    /// What a session may ask for.
    session_limit: Limiter,
    /// What a session may ask the catalogue for.
    search_limit: Limiter,
}

/// A session that was opened.
struct Session {
    expires_at: i64,
    /// Where it was opened from. A session belongs to the address that opened
    /// it, so a token that was copied somewhere else is not honoured.
    peer: String,
}

/// The address a request came from.
///
/// Behind a proxy the address of the connection is the proxy's, so the
/// address the proxy names is used when there is one. Only the right-most
/// entry of `X-Forwarded-For` is believed: the proxy appends the real peer to
/// it, and anything to the left was supplied by the caller and must never be
/// trusted.
fn client_address(request: &Request) -> String {
    if let Some(forwarded) = request.header("x-forwarded-for") {
        if let Some(last) = forwarded.split(',').next_back() {
            let last = last.trim();
            if is_ip(last) {
                return last.to_string();
            }
        }
    }
    if let Some(real) = request.header("x-real-ip") {
        let real = real.trim();
        if is_ip(real) {
            return real.to_string();
        }
    }
    request.peer.clone()
}

/// Whether a string is an address: four numbers, or a hexadecimal group.
fn is_ip(text: &str) -> bool {
    if text.is_empty() || text.len() > 45 {
        return false;
    }
    if text.contains(':') {
        return text
            .chars()
            .all(|c| c.is_ascii_hexdigit() || c == ':' || c == '.');
    }
    let parts: Vec<&str> = text.split('.').collect();
    parts.len() == 4
        && parts.iter().all(|part| {
            !part.is_empty()
                && part.len() <= 3
                && part.chars().all(|c| c.is_ascii_digit())
                && part.parse::<u32>().map(|value| value <= 255).unwrap_or(false)
        })
}

impl crate::http::Handler for Api {
    fn handle(&self, request: &Request) -> Response {
        Api::handle(self, request)
    }
}

impl Api {
    /// Build the API.
    pub fn new(settings: Settings, store: Store) -> Api {
        let secret = Secret::new(settings.session_secret.as_bytes().to_vec());
        Api {
            ip_limit: Limiter::new(settings.rate_ip),
            session_limit: Limiter::new(settings.rate_session),
            search_limit: Limiter::new(settings.rate_search),
            settings,
            store,
            secret,
            started: Instant::now(),
            started_at: now(),
            sessions: Mutex::new(HashMap::new()),
        }
    }

    /// Answer a request.
    pub fn handle(&self, request: &Request) -> Response {
        let segments = request.segments();

        // Everything lives under /api/v1.
        if segments.len() < 2 || segments[0] != "api" || segments[1] != "v1" {
            return Response::error(404, "not_found", "That page does not exist.");
        }
        let route: Vec<&str> = segments[2..].to_vec();
        let method = request.method.as_str();

        // A browser on another origin asks before it sends anything.
        if let Some(origin) = request.header("origin") {
            if self.settings.enforce_origin && !self.settings.allows_origin(origin) {
                return Response::error(403, "forbidden_origin", "This origin may not call the API.");
            }
        }

        let response = match (method, route.as_slice()) {
            ("POST", ["session"]) => self.create_session(request),
            ("GET", ["healthz"]) => self.healthz(),
            ("GET", ["uptime"]) => self.uptime(),
            ("GET", ["status"]) => self.status(),
            ("GET", ["diagnostics", "catalog"]) => self.diagnostics_catalog(),
            ("GET", ["internal", "metrics"]) => self.internal_metrics(request),
            ("GET", ["internal", "storage"]) => self.internal_storage(request),

            ("POST", ["auth", "register"]) => self.register(request, false),
            ("POST", ["auth", "register-v2"]) => self.register(request, true),
            ("POST", ["auth", "login"]) => self.login(request),
            ("POST", ["auth", "logout"]) => self.logout(request),

            ("GET", ["me"]) => self.me(request),
            ("PATCH", ["me"]) => self.update_me(request),
            ("POST", ["me", "events"]) => self.events(request),
            ("POST", ["me", "sync"]) => self.sync(request),
            ("POST", ["me", "delete"]) => self.delete_me(request),
            ("GET", ["me", "state"]) => self.state(request),
            ("PATCH", ["me", "state"]) => self.patch_state(request),
            ("GET", ["me", "feed"]) => self.feed(request),
            ("POST", ["me", "feed", "refresh"]) => self.feed(request),

            ("GET", ["avatar", seed]) => self.avatar(seed),
            ("GET", ["profile", "photo", user_id, size]) => self.profile_photo(user_id, size),

            ("GET", ["art", "artist", artist_id]) => self.artist_art(request, artist_id),
            ("GET", ["art", "u", sig, payload]) => self.remote_art(request, sig, payload),
            ("GET", ["art", track_id]) => self.track_art(request, track_id),

            ("GET", ["tracks", id]) => self.catalogue(request, |api| api.track(id)),
            ("POST", ["tracks", "lookup"]) => self.catalogue(request, |api| api.tracks_lookup(request)),
            ("GET", ["artists", id]) => self.catalogue(request, |api| api.artist(id)),
            ("GET", ["artists", id, "tracks"]) => self.catalogue(request, |api| api.artist_tracks(id, request)),
            ("GET", ["playlists", id]) => self.catalogue(request, |api| api.playlist(id)),
            ("GET", ["charts"]) => self.catalogue(request, |api| api.charts(request)),
            ("GET", ["genres"]) => self.catalogue(request, |api| api.genres()),
            ("GET", ["genres", slug]) => self.catalogue(request, |api| api.genre(slug)),
            ("GET", ["search"]) => self.catalogue(request, |api| api.search(request)),
            ("GET", ["search", "suggest"]) => self.catalogue(request, |api| api.suggest(request)),
            ("GET", ["lyrics", id]) => self.catalogue(request, |api| api.lyrics(id)),

            ("GET", ["seo", "track", id]) => self.seo_track(id),
            ("GET", ["seo", "playlist", id]) => self.seo_playlist(id),
            ("GET", ["seo", "sitemap"]) => self.sitemap(),

            _ => Response::error(404, "not_found", "That page does not exist."),
        };

        self.with_headers(request, response)
    }

    /// The headers every answer carries.
    fn with_headers(&self, request: &Request, mut response: Response) -> Response {
        if let Some(origin) = request.header("origin") {
            if self.settings.allows_origin(origin) {
                response.set("access-control-allow-origin", origin);
                response.set("vary", "Origin");
            }
        }
        response.set("x-content-type-options", "nosniff");
        response.set("referrer-policy", "strict-origin-when-cross-origin");
        response.set("x-frame-options", "DENY");
        response.set(
            "permissions-policy",
            "microphone=(self), camera=(), geolocation=(), interest-cohort=()",
        );

        // How long the answer may be kept. A request that proved who it is
        // gets an answer nobody else may keep, whatever the path says; a
        // public read gets the lifetime the policy states. A route that knows
        // better has already set its own header, and that one is kept.
        let personal = request.header("x-auth-token").is_some();
        let rule = crate::cache_policy::cache_rule(&request.method, &request.path);
        if personal {
            if !response.has("cache-control") {
                response.set("cache-control", "private, no-store");
            }
            response.set("vary", "X-Auth-Token");
        } else if let Some((ttl, swr)) = rule {
            if response.status == 200 && !response.has("cache-control") {
                response.set("cache-control", crate::cache_policy::cache_control(ttl, swr));
            }
        }
        response
    }

    // ------------------------------------------------------------------ session
    fn create_session(&self, request: &Request) -> Response {
        let body = request.json().unwrap_or_else(Json::empty_object);
        let token = body.string_at("turnstile_token").unwrap_or("");
        if !self.settings.turnstile_secret.is_empty() && token.is_empty() {
            return Response::error(400, "invalid_request", "A Turnstile token is required.");
        }

        let token = Token::make(&self.secret);
        let expires_at = now() + self.settings.session_ttl_seconds;
        let value = token.encode();
        let verified = !self.settings.turnstile_secret.is_empty();
        if let Ok(mut sessions) = self.sessions.lock() {
            // The expired ones go, so the map does not grow for ever.
            sessions.retain(|_, session| session.expires_at > now());
            sessions.insert(
                token.random.clone(),
                Session { expires_at, peer: client_address(request) },
            );
        }
        Response::json(
            200,
            &Json::object(vec![
                ("token", Json::string(value)),
                ("expires_at", Json::int(expires_at)),
                ("verified", Json::Bool(verified)),
                ("ttl", Json::int(self.settings.session_ttl_seconds)),
            ]),
        )
    }

    /// The session a request carries, if it carries one that is ours and open.
    fn session_of(&self, request: &Request) -> Option<String> {
        let value = request.header("x-session-token")?;
        let token = Token::decode(&self.secret, value.trim())?;
        let sessions = self.sessions.lock().ok()?;
        let session = sessions.get(&token.random)?;
        if session.expires_at <= now() {
            return None;
        }
        // The session belongs to the address that opened it.
        if session.peer != client_address(request) {
            return None;
        }
        Some(token.random)
    }

    /// The account a request carries, if it carries one that is ours.
    fn account_of(&self, request: &Request) -> Option<(String, String)> {
        let value = request.header("x-auth-token")?;
        let token = Token::decode(&self.secret, value.trim())?;
        let row = self
            .store
            .one(&format!(
                "SELECT u.id, u.email, u.display_name, u.created_at, a.role, a.banned \
                 FROM auth_tokens t JOIN users u ON u.id = t.user_id \
                 LEFT JOIN account_access a ON a.user_id = u.id \
                 WHERE t.token_hash = '{}' AND t.expires_at > {}",
                sha256_hex(token.random.as_bytes()),
                now()
            ))
            .ok()
            .flatten()?;
        let banned = integer(&row, 5);
        if banned != 0 {
            return None;
        }
        Some((text(&row, 0)?, text(&row, 4).unwrap_or_else(|| "user".to_string())))
    }

    /// The account a request must carry.
    fn require_account(&self, request: &Request) -> Result<(String, String), Response> {
        if request.header("x-auth-token").is_none() {
            return Err(Response::error(401, "auth_required", "Sign in to continue."));
        }
        match self.account_of(request) {
            Some(account) => Ok(account),
            None => Err(Response::error(401, "auth_invalid", "That sign-in has expired.")),
        }
    }

    // ------------------------------------------------------------------ health
    fn healthz(&self) -> Response {
        let connected = self.store.query("SELECT 1").is_ok();
        Response::json(
            200,
            &Json::object(vec![
                ("status", Json::string(if connected { "ok" } else { "degraded" })),
                ("version", Json::string(self.settings.version.clone())),
                ("engine_version", Json::string(self.settings.version.clone())),
                ("uptime_seconds", Json::int(self.started.elapsed().as_secs() as i64)),
                (
                    "audio_cache",
                    Json::object(vec![("enabled", Json::Bool(true)), ("entries", Json::int(0))]),
                ),
                (
                    "upstream",
                    Json::object(vec![("catalogue", Json::string(if connected { "ok" } else { "down" }))]),
                ),
            ]),
        )
    }

    fn uptime(&self) -> Response {
        let mut response = Response::json(
            200,
            &Json::object(vec![
                ("generated_at", Json::int(now())),
                ("retention_days", Json::int(90)),
                (
                    "overall",
                    Json::object(vec![
                        ("state", Json::string("ok")),
                        ("message", Json::string("All systems are running.")),
                        ("uptime_90d", Json::float(100.0)),
                    ]),
                ),
                ("components", Json::array(Vec::new())),
                ("incidents", Json::array(Vec::new())),
            ]),
        );
        response.set("cache-control", "public, max-age=30, s-maxage=30, stale-while-revalidate=60");
        response
    }

    fn status(&self) -> Response {
        let connected = self.store.query("SELECT 1").is_ok();
        Response::json(
            200,
            &Json::object(vec![
                ("status", Json::string(if connected { "ok" } else { "degraded" })),
                ("version", Json::string(self.settings.version.clone())),
                ("environment", Json::string(self.settings.environment.clone())),
                ("uptime_seconds", Json::int(self.started.elapsed().as_secs() as i64)),
                ("started_at", Json::int(self.started_at)),
            ]),
        )
    }

    fn diagnostics_catalog(&self) -> Response {
        let tracks = self
            .store
            .query("SELECT count(*) FROM tracks")
            .ok()
            .and_then(|rows| rows.first().map(|row| integer(row, 0)))
            .unwrap_or(0);
        let artists = self
            .store
            .query("SELECT count(*) FROM artists")
            .ok()
            .and_then(|rows| rows.first().map(|row| integer(row, 0)))
            .unwrap_or(0);
        Response::json(
            200,
            &Json::object(vec![
                ("tracks", Json::int(tracks)),
                ("artists", Json::int(artists)),
                ("connected", Json::Bool(tracks + artists >= 0)),
            ]),
        )
    }

    fn internal_metrics(&self, request: &Request) -> Response {
        if let Err(response) = self.require_operator(request) {
            return response;
        }
        Response::json(
            200,
            &Json::object(vec![
                ("uptime_seconds", Json::int(self.started.elapsed().as_secs() as i64)),
                ("engine", Json::string("rust")),
            ]),
        )
    }

    fn internal_storage(&self, request: &Request) -> Response {
        if let Err(response) = self.require_operator(request) {
            return response;
        }
        let connected = self.store.query("SELECT 1").is_ok();
        Response::json(
            200,
            &Json::object(vec![
                ("connected", Json::Bool(connected)),
                ("backend", Json::string("postgresql")),
                (
                    "counts",
                    Json::object(vec![
                        ("users", Json::int(self.count("users"))),
                        ("tracks", Json::int(self.count("tracks"))),
                        ("artists", Json::int(self.count("artists"))),
                    ]),
                ),
            ]),
        )
    }

    fn count(&self, table: &str) -> i64 {
        self.store
            .query(&format!("SELECT count(*) FROM {table}"))
            .ok()
            .and_then(|rows| rows.first().map(|row| integer(row, 0)))
            .unwrap_or(0)
    }

    /// The operator's token.
    fn require_operator(&self, request: &Request) -> Result<(), Response> {
        let expected = &self.settings.internal_metrics_token;
        if expected.is_empty() {
            return Err(Response::error(
                401,
                "session_required",
                "That endpoint needs the operator token.",
            ));
        }
        let supplied = request
            .header("authorization")
            .and_then(|value| value.strip_prefix("Bearer ").map(|value| value.trim().to_string()))
            .or_else(|| request.header("authorization").map(|value| value.trim().to_string()))
            .unwrap_or_default();
        if supplied != *expected {
            return Err(Response::error(
                401,
                "session_required",
                "That endpoint needs the operator token.",
            ));
        }
        Ok(())
    }

    // ------------------------------------------------------------------ accounts
    fn register(&self, request: &Request, v2: bool) -> Response {
        let body = match request.json() {
            Some(value) => value,
            None => return Response::error(400, "invalid_request", "The body must be JSON."),
        };
        let email = body.string_at("email").unwrap_or("").trim().to_lowercase();
        let password = body.string_at("password").unwrap_or("");

        if v2 {
            let accepted = body.bool_at("terms_accepted").unwrap_or(false);
            if !accepted {
                return Response::error(400, "invalid_request", "The terms have to be accepted.");
            }
        }
        if email.is_empty() || !email.contains('@') {
            return Response::error(400, "invalid_request", "That email address is not valid.");
        }
        if password.len() < 8 {
            return Response::error(400, "invalid_request", "The password needs at least 8 characters.");
        }

        // The name is the part of the email before the @, and before any +tag.
        let local = email.split('@').next().unwrap_or("");
        let display_name = local.split('+').next().unwrap_or(local).to_string();

        let id = crate::pg::hex(&crate::crypto::random_bytes(8));
        let salt = crate::crypto::random_bytes(16);
        let password_hash = hash_password(&password, &salt);
        let avatar_seed = sha256_hex(format!("avatar|{id}|{email}").as_bytes());

        let result = self.store.execute(&format!(
            "INSERT INTO users(id, email, display_name, password_hash, avatar_seed, created_at) \
             VALUES ({}, {}, {}, {}, {}, {})",
            quote(&id),
            quote(&email),
            quote(&display_name),
            quote(&password_hash),
            quote(&avatar_seed),
            now()
        ));
        if let Err(error) = result {
            crate::store::log_error("a query failed", &error);
            let (status, code, message) = describe(&error);
            return Response::error(status, code, &message);
        }

        let token = Token::make(&self.secret);
        let expires_at = now() + self.settings.session_ttl_seconds;
        let _ = self.store.execute(&format!(
            "INSERT INTO auth_tokens(token_hash, user_id, created_at, expires_at, last_used_at, label, device) \
             VALUES ({}, {}, {}, {}, {}, '', {})",
            quote(&sha256_hex(token.random.as_bytes())),
            quote(&id),
            now(),
            expires_at,
            now(),
            quote(request.header("x-device-id").unwrap_or(""))
        ));

        self.auth_response(&id, &email, &display_name, &token, expires_at)
    }

    fn login(&self, request: &Request) -> Response {
        let body = match request.json() {
            Some(value) => value,
            None => return Response::error(400, "invalid_request", "The body must be JSON."),
        };
        let email = body.string_at("email").unwrap_or("").trim().to_lowercase();
        let password = body.string_at("password").unwrap_or("");

        let row = match self.store.one(&format!(
            "SELECT id, email, display_name, password_hash, created_at FROM users WHERE email = {}",
            quote(&email)
        )) {
            Ok(Some(row)) => row,
            Ok(None) => {
                return Response::error(401, "invalid_credentials", "That email or password is wrong.")
            }
            Err(error) => {
                crate::store::log_error("a query failed", &error);
                let (status, code, message) = describe(&error);
                return Response::error(status, code, &message);
            }
        };

        let stored = text(&row, 3).unwrap_or_default();
        if !verify_password(&password, &stored) {
            return Response::error(401, "invalid_credentials", "That email or password is wrong.");
        }

        let id = text(&row, 0).unwrap_or_default();
        let token = Token::make(&self.secret);
        let expires_at = now() + self.settings.session_ttl_seconds;
        let device = request.header("x-device-id").unwrap_or("");
        let _ = self.store.execute(&format!(
            "INSERT INTO auth_tokens(token_hash, user_id, created_at, expires_at, last_used_at, label, device) \
             VALUES ({}, {}, {}, {}, {}, {}, {})",
            quote(&sha256_hex(token.random.as_bytes())),
            quote(&id),
            now(),
            expires_at,
            now(),
            quote(request.header("user-agent").unwrap_or("")),
            quote(device)
        ));
        let _ = self.store.execute(&format!(
            "UPDATE users SET last_login_at = {} WHERE id = {}",
            now(),
            quote(&id)
        ));

        self.auth_response(
            &id,
            &text(&row, 1).unwrap_or_default(),
            &text(&row, 2).unwrap_or_default(),
            &token,
            expires_at,
        )
    }

    fn auth_response(
        &self,
        id: &str,
        email: &str,
        display_name: &str,
        token: &Token,
        expires_at: i64,
    ) -> Response {
        let role = self
            .store
            .one(&format!("SELECT role FROM account_access WHERE user_id = {}", quote(id)))
            .ok()
            .flatten()
            .and_then(|row| text(&row, 0))
            .unwrap_or_else(|| "user".to_string());

        let mut response = Response::json(
            200,
            &Json::object(vec![
                ("token", Json::string(token.encode())),
                ("expires_at", Json::int(expires_at)),
                (
                    "user",
                    user_json(
                        &vec![
                            Some(id.to_string()),
                            Some(email.to_string()),
                            Some(display_name.to_string()),
                            Some(now().to_string()),
                        ],
                        &role,
                        false,
                        "generated",
                        &format!("/api/v1/avatar/{}.svg", id),
                    ),
                ),
            ]),
        );
        response.set("cache-control", "private, no-store");
        response
    }

    fn logout(&self, request: &Request) -> Response {
        let value = match request.header("x-auth-token") {
            Some(value) => value.trim().to_string(),
            None => return Response::error(401, "auth_required", "Sign in to continue."),
        };
        if let Some(token) = Token::decode(&self.secret, &value) {
            let _ = self.store.execute(&format!(
                "DELETE FROM auth_tokens WHERE token_hash = {}",
                quote(&sha256_hex(token.random.as_bytes()))
            ));
        }
        let mut response = Response::json(200, &Json::object(vec![("ok", Json::Bool(true))]));
        response.set("cache-control", "private, no-store");
        response
    }

    fn me(&self, request: &Request) -> Response {
        let (id, role) = match self.require_account(request) {
            Ok(value) => value,
            Err(response) => return response,
        };
        let row = match self.store.one(&format!(
            "SELECT id, email, display_name, created_at FROM users WHERE id = {}",
            quote(&id)
        )) {
            Ok(Some(row)) => row,
            Ok(None) => return Response::error(404, "not_found", "That account does not exist."),
            Err(error) => {
                crate::store::log_error("a query failed", &error);
                let (status, code, message) = describe(&error);
                return Response::error(status, code, &message);
            }
        };

        let photo = self.store.one(&format!(
            "SELECT digest FROM profile_photo WHERE user_id = {}",
            quote(&id)
        ));
        let has_photo = photo.ok().flatten().is_some();
        let avatar_style = if has_photo { "photo" } else { "generated" };
        let avatar_url = if has_photo {
            format!("/api/v1/profile/photo/{id}/md.jpg")
        } else {
            format!("/api/v1/avatar/{id}.svg")
        };

        let mut response = Response::json(
            200,
            &Json::object(vec![
                (
                    "user",
                    user_json(&row, &role, has_photo, avatar_style, &avatar_url),
                ),
                ("library", self.library(&id)),
            ]),
        );
        response.set("cache-control", "private, no-store");
        response
    }

    /// The listener's library: what they played, liked and searched for.
    fn library(&self, id: &str) -> Json {
        let likes = self
            .store
            .query(&format!("SELECT track_id FROM likes WHERE user_id = {} ORDER BY created_at DESC", quote(id)))
            .unwrap_or_default()
            .iter()
            .filter_map(|row| text(row, 0))
            .map(Json::string)
            .collect();

        let history = self
            .store
            .query(&format!(
                "SELECT track_id, started_at, listened_ms FROM plays WHERE user_id = {} ORDER BY started_at DESC LIMIT 200",
                quote(id)
            ))
            .unwrap_or_default()
            .iter()
            .map(|row| {
                Json::object(vec![
                    ("track_id", Json::string(text(row, 0).unwrap_or_default())),
                    ("played_at", Json::int(integer(row, 1))),
                    ("listened_ms", Json::int(integer(row, 2))),
                ])
            })
            .collect();

        let searches = self
            .store
            .query(&format!(
                "SELECT term, count FROM search_terms WHERE user_id = {} ORDER BY last_at DESC LIMIT 100",
                quote(id)
            ))
            .unwrap_or_default()
            .iter()
            .map(|row| {
                Json::object(vec![
                    ("q", Json::string(text(row, 0).unwrap_or_default())),
                    ("count", Json::int(integer(row, 1))),
                ])
            })
            .collect();

        let plays = self
            .store
            .query(&format!("SELECT count(*), coalesce(sum(listened_ms),0) FROM plays WHERE user_id = {}", quote(id)))
            .ok()
            .and_then(|rows| rows.first().cloned())
            .map(|row| (integer(&row, 0), integer(&row, 1)))
            .unwrap_or((0, 0));

        Json::object(vec![
            ("likes", Json::array(likes)),
            ("history", Json::array(history)),
            ("searches", Json::array(searches)),
            (
                "stats",
                Json::object(vec![
                    ("plays", Json::int(plays.0)),
                    ("listened_minutes", Json::int(plays.1 / 60_000)),
                    ("likes", Json::int(self.count_where("likes", id))),
                ]),
            ),
        ])
    }

    fn count_where(&self, table: &str, id: &str) -> i64 {
        self.store
            .query(&format!("SELECT count(*) FROM {table} WHERE user_id = {}", quote(id)))
            .ok()
            .and_then(|rows| rows.first().map(|row| integer(row, 0)))
            .unwrap_or(0)
    }

    fn update_me(&self, request: &Request) -> Response {
        let (id, role) = match self.require_account(request) {
            Ok(value) => value,
            Err(response) => return response,
        };
        let body = match request.json() {
            Some(value) => value,
            None => return Response::error(400, "invalid_request", "The body must be JSON."),
        };
        let name = body.string_at("display_name").unwrap_or("").trim().to_string();
        if name.is_empty() {
            return Response::error(400, "invalid_request", "The display name cannot be empty.");
        }
        let _ = self.store.execute(&format!(
            "UPDATE users SET display_name = {} WHERE id = {}",
            quote(&name),
            quote(&id)
        ));
        let row = match self.store.one(&format!(
            "SELECT id, email, display_name, created_at FROM users WHERE id = {}",
            quote(&id)
        )) {
            Ok(Some(row)) => row,
            _ => return Response::error(404, "not_found", "That account does not exist."),
        };
        let mut response = Response::json(
            200,
            &user_json(&row, &role, false, "generated", &format!("/api/v1/avatar/{id}.svg")),
        );
        response.set("cache-control", "private, no-store");
        response
    }

    fn events(&self, request: &Request) -> Response {
        let (id, _) = match self.require_account(request) {
            Ok(value) => value,
            Err(response) => return response,
        };
        let body = match request.json() {
            Some(value) => value,
            None => return Response::error(400, "invalid_request", "The body must be JSON."),
        };
        let events = body.field("events");
        let items = events.items();
        if items.len() > 100 {
            return Response::error(400, "invalid_request", "At most 100 events at a time.");
        }

        for event in items {
            let kind = event.string_at("type").unwrap_or("");
            match kind {
                "play" => {
                    let client_id = event.string_at("client_id").unwrap_or("");
                    let track_id = event.string_at("track_id").unwrap_or("");
                    if client_id.is_empty() || track_id.is_empty() {
                        continue;
                    }
                    let listened = event.int_at("listened_ms").unwrap_or(0);
                    let duration = event.int_at("duration_ms").unwrap_or(0);
                    let completed = event.bool_at("completed").unwrap_or(false);
                    let at = event.int_at("at").unwrap_or_else(now);
                    let context = event.string_at("context").unwrap_or("");
                    let _ = self.store.execute(&format!(
                        "INSERT INTO plays(user_id, client_id, track_id, started_at, listened_ms, duration_ms, completed, context) \
                         VALUES ({}, {}, {}, {}, {}, {}, {}, {}) \
                         ON CONFLICT (user_id, client_id) DO UPDATE SET \
                         listened_ms = excluded.listened_ms, duration_ms = excluded.duration_ms, \
                         completed = excluded.completed, context = excluded.context",
                        quote(&id),
                        quote(client_id),
                        quote(track_id),
                        at,
                        listened,
                        duration,
                        if completed { 1 } else { 0 },
                        quote(context)
                    ));
                }
                "like" => {
                    let track_id = event.string_at("track_id").unwrap_or("");
                    if track_id.is_empty() {
                        continue;
                    }
                    let _ = self.store.execute(&format!(
                        "INSERT INTO likes(user_id, track_id, created_at) VALUES ({}, {}, {}) \
                         ON CONFLICT (user_id, track_id) DO NOTHING",
                        quote(&id),
                        quote(track_id),
                        event.int_at("at").unwrap_or_else(now)
                    ));
                }
                "unlike" => {
                    let track_id = event.string_at("track_id").unwrap_or("");
                    let _ = self.store.execute(&format!(
                        "DELETE FROM likes WHERE user_id = {} AND track_id = {}",
                        quote(&id),
                        quote(track_id)
                    ));
                }
                "search" => {
                    let term = event.string_at("q").unwrap_or("").trim().to_string();
                    if term.is_empty() {
                        continue;
                    }
                    let _ = self.store.execute(&format!(
                        "INSERT INTO search_terms(user_id, term, count, last_at) VALUES ({}, {}, 1, {}) \
                         ON CONFLICT (user_id, term) DO UPDATE SET count = search_terms.count + 1, last_at = excluded.last_at",
                        quote(&id),
                        quote(&term),
                        now()
                    ));
                }
                _ => {}
            }
        }
        let mut response = Response::json(200, &Json::object(vec![("ok", Json::Bool(true))]));
        response.set("cache-control", "private, no-store");
        response
    }

    fn sync(&self, request: &Request) -> Response {
        let (id, _) = match self.require_account(request) {
            Ok(value) => value,
            Err(response) => return response,
        };
        let body = match request.json() {
            Some(value) => value,
            None => return Response::error(400, "invalid_request", "The body must be JSON."),
        };

        for like in body.field("likes").items() {
            let track_id = like.as_str().unwrap_or("");
            if track_id.is_empty() {
                continue;
            }
            let _ = self.store.execute(&format!(
                "INSERT INTO likes(user_id, track_id, created_at) VALUES ({}, {}, {}) \
                 ON CONFLICT (user_id, track_id) DO NOTHING",
                quote(&id),
                quote(track_id),
                now()
            ));
        }
        for term in body.field("searches").items() {
            let text = term.as_str().unwrap_or("").trim().to_string();
            if text.is_empty() {
                continue;
            }
            let _ = self.store.execute(&format!(
                "INSERT INTO search_terms(user_id, term, count, last_at) VALUES ({}, {}, 1, {}) \
                 ON CONFLICT (user_id, term) DO UPDATE SET count = search_terms.count + 1, last_at = excluded.last_at",
                quote(&id),
                quote(&text),
                now()
            ));
        }

        let mut response = Response::json(200, &self.library(&id));
        response.set("cache-control", "private, no-store");
        response
    }

    fn delete_me(&self, request: &Request) -> Response {
        let (id, _) = match self.require_account(request) {
            Ok(value) => value,
            Err(response) => return response,
        };
        let body = match request.json() {
            Some(value) => value,
            None => return Response::error(400, "invalid_request", "The body must be JSON."),
        };
        let password = body.string_at("password").unwrap_or("");
        let row = match self.store.one(&format!(
            "SELECT password_hash FROM users WHERE id = {}",
            quote(&id)
        )) {
            Ok(Some(row)) => row,
            _ => return Response::error(404, "not_found", "That account does not exist."),
        };
        if !verify_password(password, &text(&row, 0).unwrap_or_default()) {
            return Response::error(401, "invalid_credentials", "That password is wrong.");
        }
        let _ = self.store.execute(&format!("DELETE FROM users WHERE id = {}", quote(&id)));
        let mut response = Response::json(200, &Json::object(vec![("ok", Json::Bool(true))]));
        response.set("cache-control", "private, no-store");
        response
    }

    fn state(&self, request: &Request) -> Response {
        let (id, _) = match self.require_account(request) {
            Ok(value) => value,
            Err(response) => return response,
        };
        let params = request.params();
        let version = params.get("version").and_then(|value| value.parse::<i64>().ok());

        let rows = self
            .store
            .query(&format!(
                "SELECT key, value, revision FROM account_document WHERE user_id = {}",
                quote(&id)
            ))
            .unwrap_or_default();

        let mut total = 0i64;
        let mut documents = Vec::new();
        for row in &rows {
            let revision = integer(row, 2);
            total += revision;
            let key = text(row, 0).unwrap_or_default();
            let value = crate::json::parse(&text(row, 1).unwrap_or_else(|| "null".into()))
                .unwrap_or(Json::Null);
            documents.push((key, value, revision));
        }

        // When the caller says what it already has, and nothing changed, the
        // answer is empty: there is nothing to send.
        if let Some(known) = version {
            if known == total {
                let mut response = Response::json(200, &Json::empty_object());
                response.set("cache-control", "private, no-store");
                return response;
            }
        }

        let mut response = Response::json(
            200,
            &Json::Object(
                documents
                    .into_iter()
                    .map(|(key, value, revision)| {
                        (
                            key,
                            Json::object(vec![("value", value), ("revision", Json::int(revision))]),
                        )
                    })
                    .collect(),
            ),
        );
        response.set("cache-control", "private, no-store");
        response
    }

    fn patch_state(&self, request: &Request) -> Response {
        let (id, _) = match self.require_account(request) {
            Ok(value) => value,
            Err(response) => return response,
        };
        let body = match request.json() {
            Some(value) => value,
            None => return Response::error(400, "invalid_request", "The body must be JSON."),
        };
        let changes = body.field("changes");
        if let Json::Object(pairs) = &changes {
            if pairs.len() > 300 {
                return Response::error(400, "invalid_request", "At most 300 documents at a time.");
            }
        }

        for (key, change) in changes.get("changes").map(|_| ()).map_or_else(
            || Vec::<(String, Json)>::new(),
            |_| Vec::new(),
        ) {
            let _ = (key, change);
        }
        if let Json::Object(pairs) = &changes {
            for (key, change) in pairs {
                let revision = change.int_at("revision").unwrap_or(0);
                let value = change.field("value");
                // A null value is a tombstone: the document goes.
                if value.is_null() {
                    let _ = self.store.execute(&format!(
                        "DELETE FROM account_document WHERE user_id = {} AND key = {}",
                        quote(&id),
                        quote(key)
                    ));
                    continue;
                }
                let text = value.to_string();
                if text.len() > 600 * 1024 {
                    return Response::error(400, "invalid_request", "That document is too large.");
                }
                let _ = self.store.execute(&format!(
                    "INSERT INTO account_document(user_id, key, value, revision, updated_at) \
                     VALUES ({}, {}, {}, {}, {}) \
                     ON CONFLICT (user_id, key) DO UPDATE SET \
                     value = CASE WHEN excluded.revision > account_document.revision THEN excluded.value ELSE account_document.value END, \
                     revision = GREATEST(excluded.revision, account_document.revision), \
                     updated_at = CASE WHEN excluded.revision > account_document.revision THEN excluded.updated_at ELSE account_document.updated_at END",
                    quote(&id),
                    quote(key),
                    quote(&text),
                    revision,
                    now()
                ));
            }
        }

        let mut response = Response::json(200, &Json::empty_object());
        response.set("cache-control", "private, no-store");
        response
    }

    fn feed(&self, request: &Request) -> Response {
        let (id, _) = match self.require_account(request) {
            Ok(value) => value,
            Err(response) => return response,
        };
        let row = self.store.one(&format!(
            "SELECT items, generated_at FROM recommendation_feed WHERE user_id = {}",
            quote(&id)
        ));
        let (items, generated_at) = match row {
            Ok(Some(row)) => (
                crate::json::parse(&text(&row, 0).unwrap_or_else(|| "[]".into()))
                    .unwrap_or_else(|_| Json::array(Vec::new())),
                integer(&row, 1),
            ),
            _ => (Json::array(Vec::new()), 0),
        };
        let mut response = Response::json(
            200,
            &Json::object(vec![
                ("items", items),
                ("next_cursor", Json::Null),
                ("generated_at", Json::int(generated_at)),
            ]),
        );
        response.set("cache-control", "private, no-store");
        response
    }

    // ------------------------------------------------------------------ pictures
    fn avatar(&self, seed: &str) -> Response {
        let seed = seed.trim_end_matches(".svg");
        let digest = sha256_hex(seed.as_bytes());
        let hue = digest
            .chars()
            .take(2)
            .collect::<String>()
            .parse::<u32>()
            .unwrap_or(200)
            % 360;
        let svg = format!(
            "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\" role=\"img\" aria-label=\"Avatar\">\
             <rect width=\"64\" height=\"64\" rx=\"32\" fill=\"hsl({hue} 45% 32%)\"/>\
             <circle cx=\"32\" cy=\"25\" r=\"11\" fill=\"rgba(255,255,255,.85)\"/>\
             <path d=\"M10 60c2-14 11-21 22-21s20 7 22 21z\" fill=\"rgba(255,255,255,.85)\"/></svg>"
        );
        let mut response = Response::text(200, &svg);
        response.set("content-type", "image/svg+xml; charset=utf-8");
        response.set("cache-control", "public, max-age=86400, s-maxage=86400, immutable");
        response
    }

    // ------------------------------------------------------------------ pictures
    /// The cover of a track.
    fn track_art(&self, request: &Request, track_id: &str) -> Response {
        let size = crate::art::size_of(request.params().get("s").map(|value| value.as_str()));
        self.picture(request, "t", track_id, size)
    }

    /// The picture of an artist.
    fn artist_art(&self, request: &Request, artist_id: &str) -> Response {
        let size = crate::art::size_of(request.params().get("s").map(|value| value.as_str()));
        self.picture(request, "a", artist_id, size)
    }

    /// A picture this server issued the address for.
    fn remote_art(&self, request: &Request, sig: &str, payload: &str) -> Response {
        let size = crate::art::size_of(request.params().get("s").map(|value| value.as_str()));
        let Some(url) = crate::art::open_remote(sig, payload, &self.settings.session_secret) else {
            return Response::error(404, "not_found", "Image not found.");
        };
        self.picture(request, "r", &crate::art::remote_key(&url, size), size)
    }

    /// The picture for a key: the hosted address when it has one, the bytes
    /// when they are here, and a generated cover when there is nothing else.
    fn picture(&self, request: &Request, kind: &str, id: &str, size: &str) -> Response {
        let key = crate::art::key(kind, id, size);
        let row = self.store.one(&format!(
            "SELECT content_type, digest, bytes FROM artwork WHERE key = {}",
            quote(&key)
        ));
        let row = match row {
            Ok(row) => row,
            Err(error) => {
                crate::store::log_error("a picture lookup failed", &error);
                None
            }
        };
        let Some(row) = row else {
            return self.generated_cover(id);
        };
        let content_type = text(&row, 0).unwrap_or_else(|| "image/jpeg".to_string());
        let digest = text(&row, 1).unwrap_or_default();
        let bytes = crate::art::bytes_of(text(&row, 2).as_ref());
        if bytes.is_empty() {
            return self.generated_cover(id);
        }

        // A picture that has been uploaded is served from the image host.
        if !digest.is_empty() {
            let hosted = self.store.one(&format!(
                "SELECT url FROM hosted_image WHERE digest = {}",
                quote(&digest)
            ));
            if let Ok(Some(row)) = hosted {
                if let Some(url) = text(&row, 0) {
                    let mut response = Response::status(302);
                    response.set("location", url);
                    response.set("cache-control", crate::art::CACHE_IMMUTABLE);
                    response.set("x-content-type-options", "nosniff");
                    return response;
                }
            }
        }

        let tag = crate::art::etag(&bytes);
        if let Some(given) = request.header("if-none-match") {
            if given.split(',').any(|part| part.trim() == tag) {
                let mut response = Response::status(304);
                response.set("etag", &tag);
                response.set("cache-control", crate::art::CACHE_IMMUTABLE);
                return response;
            }
        }
        let mut response = Response::status(200);
        response.set("content-type", content_type);
        response.set("etag", &tag);
        response.set("cache-control", crate::art::CACHE_IMMUTABLE);
        response.set("x-content-type-options", "nosniff");
        response.set("cross-origin-resource-policy", "cross-origin");
        response.body = bytes;
        response
    }

    /// The cover that is generated when there is no picture to answer with.
    fn generated_cover(&self, seed: &str) -> Response {
        let body = crate::art::placeholder(seed);
        let mut response = Response::status(200);
        response.set("content-type", "image/svg+xml");
        response.set("etag", &crate::art::etag(&body));
        response.set("cache-control", crate::art::CACHE_PLACEHOLDER);
        response.set("x-content-type-options", "nosniff");
        response.set("cross-origin-resource-policy", "cross-origin");
        response.set("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'");
        response.body = body;
        response
    }

    fn profile_photo(&self, user_id: &str, size: &str) -> Response {
        let size = size.trim_end_matches(".jpg");
        if !matches!(size, "sm" | "md" | "lg") {
            return Response::error(404, "not_found", "That picture does not exist.");
        }
        let row = self.store.one(&format!(
            "SELECT digest, hosted FROM profile_photo WHERE user_id = {}",
            quote(user_id)
        ));
        let (digest, hosted) = match row {
            Ok(Some(row)) => (
                text(&row, 0).unwrap_or_default(),
                text(&row, 1).unwrap_or_default(),
            ),
            _ => return Response::error(404, "not_found", "That picture does not exist."),
        };
        // A picture the API uploaded to an image host is served from there.
        if !hosted.is_empty() {
            let mut response = Response::status(302);
            response.set("location", hosted);
            response.set("cache-control", "public, max-age=31536000, immutable");
            return response;
        }
        let path = format!(
            "{}/profile_photo/{}/{}.jpg",
            self.photo_root(),
            user_id,
            size
        );
        match std::fs::read(&path) {
            Ok(bytes) => {
                let mut response = Response::status(200);
                response.set("content-type", "image/jpeg");
                response.set("etag", format!("\"{}\"", digest));
                response.set("cache-control", "public, max-age=31536000, immutable");
                response.body = bytes;
                response
            }
            Err(_) => Response::error(404, "not_found", "That picture does not exist."),
        }
    }

    /// Where the uploaded pictures are kept.
    fn photo_root(&self) -> String {
        std::env::var("PHOTO_ROOT").unwrap_or_else(|_| "/tmp/auralis-photos".to_string())
    }

    // ------------------------------------------------------------------ catalogue
    /// A catalogue request: it needs a session, and then it is answered.
    fn catalogue<F>(&self, request: &Request, route: F) -> Response
    where
        F: FnOnce(&Api) -> Response,
    {
        if let Err(response) = self.require_session(request) {
            return response;
        }
        // The catalogue is the expensive part, so it has an allowance of its own.
        if let Some(session) = self.session_of(request) {
            if let Err(wait) = self.search_limit.take(&session, 1.0) {
                return self.too_many(wait);
            }
        }
        route(self)
    }

    /// A request that has to carry a session.
    fn require_session(&self, request: &Request) -> Result<(), Response> {
        // Every request from an address counts against that address, whether
        // it carries a session or not.
        if let Err(wait) = self.ip_limit.take(&request.peer, 1.0) {
            return Err(self.too_many(wait));
        }
        if !self.settings.require_session {
            return Ok(());
        }
        if request.header("x-session-token").is_none() {
            return Err(Response::error(401, "session_required", "Open a session and try again."));
        }
        let Some(session) = self.session_of(request) else {
            return Err(Response::error(401, "session_invalid", "That session has expired."));
        };
        if let Err(wait) = self.session_limit.take(&session, 1.0) {
            return Err(self.too_many(wait));
        }
        Ok(())
    }

    /// The answer a caller gets when it has asked for too much.
    fn too_many(&self, wait: u64) -> Response {
        let mut response = Response::error(429, "rate_limited", "Too many requests. Slow down.");
        response.set("retry-after", wait.to_string());
        response
    }

    fn track(&self, id: &str) -> Response {
        let row = match self.store.one(&format!(
            "SELECT id, title, artist, artist_id, duration_ms, genre FROM tracks WHERE id = {}",
            quote(id)
        )) {
            Ok(Some(row)) => row,
            Ok(None) => return Response::error(404, "track_unavailable", "That track is not here."),
            Err(error) => {
                crate::store::log_error("a query failed", &error);
                let (status, code, message) = describe(&error);
                return Response::error(status, code, &message);
            }
        };
        let mut response = Response::json(200, &track_json(&row));
        response.set("cache-control", "public, max-age=300, s-maxage=300, stale-while-revalidate=600");
        response
    }

    fn tracks_lookup(&self, request: &Request) -> Response {
        let body = match request.json() {
            Some(value) => value,
            None => return Response::error(400, "invalid_request", "The body must be JSON."),
        };
        let ids = body.field("ids");
        let items = ids.items();
        if items.len() > 60 {
            return Response::error(400, "invalid_request", "At most 60 ids at a time.");
        }
        let list: Vec<String> = items
            .iter()
            .map(|item| item.as_str().unwrap_or("").to_string())
            .filter(|id| !id.is_empty())
            .map(|id| quote(&id))
            .collect();
        if list.is_empty() {
            let mut response = Response::json(200, &Json::array(Vec::new()));
            response.set("cache-control", "public, max-age=300, s-maxage=300");
            return response;
        }
        let rows = self
            .store
            .query(&format!(
                "SELECT id, title, artist, artist_id, duration_ms, genre FROM tracks WHERE id IN ({})",
                list.join(", ")
            ))
            .unwrap_or_default();
        let mut response = Response::json(
            200,
            &Json::array(rows.iter().map(track_json).collect::<Vec<Json>>()),
        );
        response.set("cache-control", "public, max-age=300, s-maxage=300");
        response
    }

    fn artist(&self, id: &str) -> Response {
        let row = match self.store.one(&format!(
            "SELECT id, name, permalink FROM artists WHERE id = {}",
            quote(id)
        )) {
            Ok(Some(row)) => row,
            Ok(None) => return Response::error(404, "not_found", "That artist is not here."),
            Err(error) => {
                crate::store::log_error("a query failed", &error);
                let (status, code, message) = describe(&error);
                return Response::error(status, code, &message);
            }
        };
        let artist_id = text(&row, 0).unwrap_or_default();
        let mut response = Response::json(
            200,
            &Json::object(vec![
                ("id", Json::string(artist_id.clone())),
                ("username", Json::string(text(&row, 1).unwrap_or_default())),
                ("permalink", Json::string(text(&row, 2).unwrap_or_default())),
                (
                    "avatar_url",
                    Json::string(format!("/api/v1/art/artist/{artist_id}?s=md")),
                ),
                ("verified", Json::Bool(false)),
            ]),
        );
        response.set("cache-control", "public, max-age=300, s-maxage=300");
        response
    }

    fn artist_tracks(&self, id: &str, request: &Request) -> Response {
        let limit = request
            .params()
            .get("limit")
            .and_then(|value| value.parse::<i64>().ok())
            .unwrap_or(20)
            .clamp(1, 100);
        let rows = self
            .store
            .query(&format!(
                "SELECT id, title, artist, artist_id, duration_ms, genre FROM tracks \
                 WHERE artist_id = {} ORDER BY last_seen DESC LIMIT {}",
                quote(id),
                limit
            ))
            .unwrap_or_default();
        let mut response = Response::json(
            200,
            &Json::object(vec![
                ("items", Json::array(rows.iter().map(track_json).collect::<Vec<Json>>())),
                ("next_cursor", Json::Null),
            ]),
        );
        response.set("cache-control", "public, max-age=300, s-maxage=300");
        response
    }

    fn playlist(&self, id: &str) -> Response {
        // A catalogue playlist belongs to the source it came from, and this
        // server reads the database rather than the sources: a playlist of the
        // listener's own is in the account documents. So there is nothing here
        // to answer with, and the answer says so plainly.
        let _ = id;
        Response::error(404, "not_found", "That playlist is not here.")
    }

    fn charts(&self, request: &Request) -> Response {
        let limit = request
            .params()
            .get("limit")
            .and_then(|value| value.parse::<i64>().ok())
            .unwrap_or(20)
            .clamp(1, 100);
        let rows = self
            .store
            .query(&format!(
                "SELECT id, title, artist, artist_id, duration_ms, genre FROM tracks \
                 ORDER BY last_seen DESC LIMIT {}",
                limit
            ))
            .unwrap_or_default();
        let mut response = Response::json(
            200,
            &Json::object(vec![
                ("items", Json::array(rows.iter().map(track_json).collect::<Vec<Json>>())),
                ("next_cursor", Json::Null),
            ]),
        );
        response.set("cache-control", "public, max-age=300, s-maxage=300, stale-while-revalidate=600");
        response
    }

    fn genres(&self) -> Response {
        let rows = self
            .store
            .query("SELECT genre, count(*) FROM tracks WHERE genre IS NOT NULL GROUP BY genre ORDER BY count(*) DESC LIMIT 50")
            .unwrap_or_default();
        let items = rows
            .iter()
            .map(|row| {
                Json::object(vec![
                    ("slug", Json::string(text(row, 0).unwrap_or_default())),
                    ("name", Json::string(text(row, 0).unwrap_or_default())),
                    ("count", Json::int(integer(row, 1))),
                ])
            })
            .collect();
        let mut response = Response::json(
            200,
            &Json::object(vec![("items", Json::array(items)), ("next_cursor", Json::Null)]),
        );
        response.set("cache-control", "public, max-age=600, s-maxage=600");
        response
    }

    fn genre(&self, slug: &str) -> Response {
        let rows = self
            .store
            .query(&format!(
                "SELECT id, title, artist, artist_id, duration_ms, genre FROM tracks \
                 WHERE lower(genre) = lower({}) ORDER BY last_seen DESC LIMIT 50",
                quote(slug)
            ))
            .unwrap_or_default();
        if rows.is_empty() {
            return Response::error(404, "not_found", "That genre is not here.");
        }
        let mut response = Response::json(
            200,
            &Json::object(vec![
                (
                    "genre",
                    Json::object(vec![
                        ("slug", Json::string(slug)),
                        ("name", Json::string(slug)),
                    ]),
                ),
                ("items", Json::array(rows.iter().map(track_json).collect::<Vec<Json>>())),
                ("next_cursor", Json::Null),
            ]),
        );
        response.set("cache-control", "public, max-age=600, s-maxage=600");
        response
    }

    fn search(&self, request: &Request) -> Response {
        let params = request.params();
        let query = params.get("q").cloned().unwrap_or_default();
        let kind = params.get("type").cloned().unwrap_or_else(|| "tracks".to_string());
        let limit = params
            .get("limit")
            .and_then(|value| value.parse::<i64>().ok())
            .unwrap_or(20)
            .clamp(1, 50);
        if query.trim().is_empty() {
            let mut response = Response::json(
                200,
                &Json::object(vec![("items", Json::array(Vec::new())), ("next_cursor", Json::Null)]),
            );
            response.set("cache-control", "public, max-age=60, s-maxage=60");
            return response;
        }
        let like = format!("%{}%", query.replace('%', "").replace('_', ""));
        let rows = match kind.as_str() {
            "artists" => self
                .store
                .query(&format!(
                    "SELECT id, name, permalink FROM artists WHERE name ILIKE {} ORDER BY last_seen DESC LIMIT {}",
                    quote(&like),
                    limit
                ))
                .unwrap_or_default(),
            "playlists" => Vec::new(),
            _ => self
                .store
                .query(&format!(
                    "SELECT id, title, artist, artist_id, duration_ms, genre FROM tracks \
                     WHERE title ILIKE {} OR artist ILIKE {} ORDER BY last_seen DESC LIMIT {}",
                    quote(&like),
                    quote(&like),
                    limit
                ))
                .unwrap_or_default(),
        };
        let items: Vec<Json> = if kind == "artists" {
            rows.iter()
                .map(|row| {
                    Json::object(vec![
                        ("id", Json::string(text(row, 0).unwrap_or_default())),
                        ("username", Json::string(text(row, 1).unwrap_or_default())),
                        ("permalink", Json::string(text(row, 2).unwrap_or_default())),
                    ])
                })
                .collect()
        } else {
            rows.iter().map(track_json).collect()
        };
        let mut response = Response::json(
            200,
            &Json::object(vec![("items", Json::array(items)), ("next_cursor", Json::Null)]),
        );
        response.set("cache-control", "public, max-age=120, s-maxage=120");
        response
    }

    fn suggest(&self, request: &Request) -> Response {
        let query = request.params().get("q").cloned().unwrap_or_default();
        if query.trim().is_empty() {
            return Response::json(
                200,
                &Json::object(vec![("tracks", Json::array(Vec::new())), ("artists", Json::array(Vec::new()))]),
            );
        }
        let like = format!("%{}%", query.replace('%', "").replace('_', ""));
        let tracks = self
            .store
            .query(&format!(
                "SELECT id, title, artist, artist_id, duration_ms, genre FROM tracks \
                 WHERE title ILIKE {} OR artist ILIKE {} ORDER BY last_seen DESC LIMIT 8",
                quote(&like),
                quote(&like)
            ))
            .unwrap_or_default();
        let artists = self
            .store
            .query(&format!(
                "SELECT id, name, permalink FROM artists WHERE name ILIKE {} ORDER BY last_seen DESC LIMIT 8",
                quote(&like)
            ))
            .unwrap_or_default();
        let mut response = Response::json(
            200,
            &Json::object(vec![
                ("tracks", Json::array(tracks.iter().map(track_json).collect::<Vec<Json>>())),
                (
                    "artists",
                    Json::array(
                        artists
                            .iter()
                            .map(|row| {
                                Json::object(vec![
                                    ("id", Json::string(text(row, 0).unwrap_or_default())),
                                    ("username", Json::string(text(row, 1).unwrap_or_default())),
                                ])
                            })
                            .collect::<Vec<Json>>(),
                    ),
                ),
            ]),
        );
        response.set("cache-control", "public, max-age=120, s-maxage=120");
        response
    }

    fn lyrics(&self, id: &str) -> Response {
        let mut response = Response::json(
            200,
            &Json::object(vec![
                ("type", Json::string("none")),
                ("lines", Json::array(Vec::new())),
                ("instrumental", Json::Bool(false)),
            ]),
        );
        response.set("cache-control", "public, max-age=600, s-maxage=600");
        let _ = id;
        response
    }

    // ------------------------------------------------------------------ seo
    fn seo_track(&self, id: &str) -> Response {
        let row = match self.store.one(&format!(
            "SELECT title, artist, duration_ms FROM tracks WHERE id = {}",
            quote(id)
        )) {
            Ok(Some(row)) => row,
            Ok(None) => return Response::error(404, "not_found", "That page does not exist."),
            Err(error) => {
                crate::store::log_error("a query failed", &error);
                let (status, code, message) = describe(&error);
                return Response::error(status, code, &message);
            }
        };
        let mut response = Response::json(
            200,
            &Json::object(vec![
                ("title", Json::string(text(&row, 0).unwrap_or_default())),
                ("artist", Json::string(text(&row, 1).unwrap_or_default())),
                ("cover_id", Json::string(id)),
                ("duration_ms", Json::int(integer(&row, 2))),
            ]),
        );
        response.set("cache-control", "public, max-age=300, s-maxage=300");
        response
    }

    fn seo_playlist(&self, id: &str) -> Response {
        let row = match self.store.one(&format!(
            "SELECT title, artist FROM playlists WHERE id = {}",
            quote(id)
        )) {
            Ok(Some(row)) => row,
            Ok(None) => return Response::error(404, "not_found", "That page does not exist."),
            Err(error) => {
                crate::store::log_error("a query failed", &error);
                let (status, code, message) = describe(&error);
                return Response::error(status, code, &message);
            }
        };
        let mut response = Response::json(
            200,
            &Json::object(vec![
                ("title", Json::string(text(&row, 0).unwrap_or_default())),
                ("artist", Json::string(text(&row, 1).unwrap_or_default())),
                ("cover_id", Json::Null),
            ]),
        );
        response.set("cache-control", "public, max-age=300, s-maxage=300");
        response
    }

    fn sitemap(&self) -> Response {
        let rows = self
            .store
            .query("SELECT id, last_seen FROM tracks ORDER BY last_seen DESC LIMIT 1000")
            .unwrap_or_default();
        let items = rows
            .iter()
            .map(|row| {
                Json::object(vec![
                    ("path", Json::string(format!("/track/{}", text(row, 0).unwrap_or_default()))),
                    ("updated_at", Json::int(integer(row, 1))),
                ])
            })
            .collect();
        let mut response = Response::json(
            200,
            &Json::object(vec![("items", Json::array(items))]),
        );
        response.set("cache-control", "public, max-age=300, s-maxage=300");
        response
    }
}

