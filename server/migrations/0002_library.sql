-- The listener's library: what they played, what they liked, what they searched
-- for, and the documents their devices keep in step with the account.

-- One row per play. A play carries a client-generated id, so a retry or a
-- progress update updates the row instead of counting a second one.
CREATE TABLE plays (
    id          BIGSERIAL PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id   TEXT NOT NULL,
    track_id    TEXT NOT NULL,
    started_at  BIGINT NOT NULL,
    listened_ms BIGINT NOT NULL DEFAULT 0,
    duration_ms BIGINT NOT NULL DEFAULT 0,
    completed   INTEGER NOT NULL DEFAULT 0,
    context     TEXT NOT NULL DEFAULT '',
    UNIQUE (user_id, client_id)
);
CREATE INDEX idx_plays_user_time ON plays(user_id, started_at DESC);
CREATE INDEX idx_plays_user_track ON plays(user_id, track_id);

CREATE TABLE likes (
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    track_id   TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    PRIMARY KEY (user_id, track_id)
);

CREATE TABLE search_terms (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    term    TEXT NOT NULL,
    count   INTEGER NOT NULL DEFAULT 1,
    last_at BIGINT NOT NULL,
    PRIMARY KEY (user_id, term)
);

-- Versioned documents: playlists, preferences, interests and anything else a
-- device mirrors. ``revision`` is what makes a stale device lose.
CREATE TABLE account_document (
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key        TEXT NOT NULL,
    value      TEXT NOT NULL,
    revision   INTEGER NOT NULL DEFAULT 1,
    updated_at BIGINT NOT NULL,
    PRIMARY KEY (user_id, key)
);

-- The twelve-hour recommendation feed, generated once and reused.
CREATE TABLE recommendation_feed (
    user_id      TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    items        TEXT NOT NULL,
    generated_at BIGINT NOT NULL
);
