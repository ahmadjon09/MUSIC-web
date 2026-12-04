-- The pictures themselves.
--
-- A cover is a picture of a recording, and a picture of an artist is a picture
-- of a name. They are kept here with the digest of their bytes, so any server
-- can answer a picture without asking the network for it: the bytes are in
-- the database, and the address of the hosted copy is looked up by the digest.
--
-- The key says what the picture is of — "t-<track>-<size>" for a cover,
-- "a-<artist>-<size>" for an artist, "r-<hash>" for a picture this server
-- issued the address for — so the same picture is only stored once.

CREATE TABLE artwork (
    key          TEXT PRIMARY KEY,
    content_type TEXT NOT NULL DEFAULT '',
    digest       TEXT NOT NULL DEFAULT '',
    bytes        BYTEA NOT NULL,
    updated_at   BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX idx_artwork_updated ON artwork(updated_at);
