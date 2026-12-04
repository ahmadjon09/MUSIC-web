-- Following, and the direct messages that follow from it.

CREATE TABLE user_follow (
    follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    target_type TEXT NOT NULL CHECK (target_type IN ('user','artist')),
    target_id   TEXT NOT NULL,
    created_at  BIGINT NOT NULL,
    PRIMARY KEY (follower_id, target_type, target_id)
);
CREATE INDEX idx_user_follow_target ON user_follow(target_type, target_id);
CREATE INDEX idx_user_follow_follower ON user_follow(follower_id, created_at DESC);

CREATE TABLE dm_conversation (
    id         TEXT PRIMARY KEY,
    kind       TEXT NOT NULL DEFAULT 'direct' CHECK (kind IN ('direct')),
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL
);

CREATE TABLE dm_participant (
    conversation_id TEXT NOT NULL REFERENCES dm_conversation(id) ON DELETE CASCADE,
    user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    joined_at       BIGINT NOT NULL,
    last_read_at    BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (conversation_id, user_id)
);
CREATE INDEX idx_dm_participant_user ON dm_participant(user_id, last_read_at DESC);

CREATE TABLE dm_message (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES dm_conversation(id) ON DELETE CASCADE,
    sender_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind            TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text','track','image','audio','system')),
    body            TEXT NOT NULL DEFAULT '',
    track_id        TEXT,
    media_path      TEXT,
    media_mime      TEXT,
    media_size      BIGINT,
    expires_at      BIGINT,
    created_at      BIGINT NOT NULL
);
CREATE INDEX idx_dm_message_conv ON dm_message(conversation_id, created_at DESC);
CREATE INDEX idx_dm_message_expires ON dm_message(expires_at) WHERE expires_at IS NOT NULL;
