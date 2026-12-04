-- Images hosted outside this server.
--
-- The API fetches a cover once and hands it to an image host (imgbb.com); from
-- then on the picture is served from that host's CDN, so this server is not
-- woken for an image and the picture is fast everywhere.
--
-- The digest of the bytes is the key: the same cover is uploaded once no matter
-- how many tracks use it, and a restart does not upload it again.

CREATE TABLE hosted_image (
    digest       TEXT PRIMARY KEY,
    url          TEXT NOT NULL,
    content_type TEXT NOT NULL DEFAULT '',
    bytes        BIGINT NOT NULL DEFAULT 0,
    uploaded_at  BIGINT NOT NULL
);
CREATE INDEX idx_hosted_image_uploaded ON hosted_image(uploaded_at);
