-- Profile photos hosted outside this server.
--
-- The three square sizes of a listener's photo are uploaded to the image host
-- (imgbb.com) so the picture is served from its CDN. The map from size to
-- address is kept next to the photo's own row.

ALTER TABLE profile_photo ADD COLUMN hosted TEXT NOT NULL DEFAULT '';
