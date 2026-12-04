-- Accounts: who the listener is, how they sign in, and what the operator may do.
--
-- Every timestamp is epoch seconds in a BIGINT, so no session timezone or
-- daylight-saving rule can move a row's time under the application.

CREATE TABLE users (
    id            TEXT PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE,
    display_name  TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    avatar_seed   TEXT NOT NULL,
    created_at    BIGINT NOT NULL,
    last_login_at BIGINT
);

-- Only the SHA-256 of a token is stored, so a leaked database does not leak
-- sessions. ``device`` names the browser holding the token.
CREATE TABLE auth_tokens (
    token_hash   TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at   BIGINT NOT NULL,
    expires_at   BIGINT NOT NULL,
    last_used_at BIGINT NOT NULL,
    label        TEXT NOT NULL DEFAULT '',
    device       TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_auth_tokens_user ON auth_tokens(user_id);
CREATE INDEX idx_auth_tokens_device ON auth_tokens(user_id, device);

-- The uploaded picture, if the listener has one. Without it the generated
-- vector avatar is shown.
CREATE TABLE profile_photo (
    user_id     TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    digest      TEXT NOT NULL,
    uploaded_at BIGINT NOT NULL
);

-- The operator's view of an account: its role, and whether it is locked out.
CREATE TABLE account_access (
    user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    role       TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')),
    banned     INTEGER NOT NULL DEFAULT 0,
    reason     TEXT NOT NULL DEFAULT '',
    updated_at BIGINT NOT NULL
);

-- What the operator did, and when.
CREATE TABLE admin_audit (
    id        BIGSERIAL PRIMARY KEY,
    actor_id  TEXT NOT NULL,
    target_id TEXT NOT NULL,
    action    TEXT NOT NULL,
    reason    TEXT NOT NULL DEFAULT '',
    at        BIGINT NOT NULL
);
CREATE INDEX idx_admin_audit_target ON admin_audit(target_id);

-- Measured operational samples: one row per second.
CREATE TABLE admin_sample (
    at                  BIGINT PRIMARY KEY,
    cpu_percent         DOUBLE PRECISION,
    rss_mb              DOUBLE PRECISION,
    disk_used_percent   DOUBLE PRECISION,
    requests_per_second DOUBLE PRECISION,
    errors_per_second   DOUBLE PRECISION,
    latency_ms          DOUBLE PRECISION
);

-- The consent receipt: which version of the terms the listener accepted.
CREATE TABLE account_consent (
    user_id     TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    version     TEXT NOT NULL,
    accepted_at BIGINT NOT NULL
);
