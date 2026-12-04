-- The track directory: every track and artist this server has shown, by opaque id.
--
-- It resolves an id back to a source (so the stream and artist endpoints can
-- find the audio), renders the listener's history and likes without asking an
-- upstream again, and holds each cover address until the artwork service has
-- fetched the image.

CREATE TABLE tracks (
    id          TEXT PRIMARY KEY,
    source      TEXT NOT NULL,
    title       TEXT NOT NULL,
    artist      TEXT NOT NULL,
    artist_id   TEXT NOT NULL DEFAULT '',
    duration_ms BIGINT NOT NULL DEFAULT 0,
    genre       TEXT,
    art_url     TEXT,
    ref         TEXT NOT NULL DEFAULT '{}',
    first_seen  BIGINT NOT NULL,
    last_seen   BIGINT NOT NULL
);
CREATE INDEX idx_tracks_last_seen ON tracks(last_seen);

CREATE TABLE artists (
    id        TEXT PRIMARY KEY,
    source    TEXT NOT NULL,
    name      TEXT NOT NULL,
    permalink TEXT NOT NULL DEFAULT '',
    art_url   TEXT,
    ref       TEXT NOT NULL DEFAULT '{}',
    last_seen BIGINT NOT NULL
);
CREATE INDEX idx_artists_last_seen ON artists(last_seen);
