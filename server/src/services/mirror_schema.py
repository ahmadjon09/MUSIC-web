"""The edge database's schema, and the statements that keep it in step.

Kept apart from ``mirror.py`` so the shape of the durable copy is one file that can be
read (and reviewed) on its own. It is deliberately close to the local SQLite tables: the
same columns, the same primary keys, so a restore is a straight copy and a conflict is
resolved by "the newer write wins" rather than by field-by-field guessing.

Three groups:

* ``acct_*``  an account, its sign-ins, likes, plays, searches and profile photo.
* ``status_*`` the 90-day uptime record (raw probes, daily rollups, incidents).
* ``mirror_outbox`` the local queue of changes still to be sent, and
  ``mirror_state`` a tiny key/value of "what has been restored".

Nothing here contains a password hash's plaintext, a token, a photo's bytes or an email
in the clear beyond what an account needs. Session tokens are only ever stored as the
digest the local database already keeps.
"""

from __future__ import annotations

SCHEMA: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS acct_audit (id INTEGER PRIMARY KEY, actor_id TEXT NOT NULL, target_id TEXT NOT NULL, action TEXT NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS acct_access (user_id TEXT PRIMARY KEY, role TEXT NOT NULL, banned INTEGER NOT NULL, reason TEXT NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS status_restart (started_at INTEGER PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS acct_document (
        user_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
        revision INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        PRIMARY KEY(user_id,key)
    );
    CREATE TABLE IF NOT EXISTS acct_consent (
        user_id TEXT PRIMARY KEY, version TEXT NOT NULL, accepted_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS acct_feed (
        user_id TEXT PRIMARY KEY, items TEXT NOT NULL, generated_at INTEGER NOT NULL
    );
    """,
    # ---- accounts
    """
    CREATE TABLE IF NOT EXISTS acct_user (
        id            TEXT PRIMARY KEY,
        email         TEXT NOT NULL UNIQUE,
        display_name  TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        avatar_seed   TEXT NOT NULL,
        created_at    INTEGER NOT NULL,
        last_login_at INTEGER,
        updated_at    INTEGER NOT NULL,
        deleted       INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS acct_token (
        token_hash   TEXT PRIMARY KEY,
        user_id      TEXT NOT NULL,
        created_at   INTEGER NOT NULL,
        expires_at   INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL,
        label        TEXT NOT NULL DEFAULT '',
        device       TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_acct_token_user ON acct_token(user_id);

    CREATE TABLE IF NOT EXISTS acct_like (
        user_id    TEXT NOT NULL,
        track_id   TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted    INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, track_id)
    );

    CREATE TABLE IF NOT EXISTS acct_play (
        user_id     TEXT NOT NULL,
        client_id   TEXT NOT NULL,
        track_id    TEXT NOT NULL,
        started_at  INTEGER NOT NULL,
        listened_ms INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        completed   INTEGER NOT NULL DEFAULT 0,
        context     TEXT NOT NULL DEFAULT '',
        updated_at  INTEGER NOT NULL,
        PRIMARY KEY (user_id, client_id)
    );
    CREATE INDEX IF NOT EXISTS idx_acct_play_user ON acct_play(user_id, started_at DESC);

    CREATE TABLE IF NOT EXISTS acct_search (
        user_id TEXT NOT NULL,
        term    TEXT NOT NULL,
        count   INTEGER NOT NULL DEFAULT 1,
        last_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, term)
    );

    CREATE TABLE IF NOT EXISTS acct_photo (
        user_id     TEXT PRIMARY KEY,
        digest      TEXT NOT NULL,
        uploaded_at INTEGER NOT NULL,
        -- The 512px square, base64 JPEG (about 60 kB). D1 has no blob type and the HTTP
        -- query API speaks JSON, so text is the honest column; without the bytes a
        -- rebuilt Space would know a listener has a photo but not what it looks like.
        bytes       TEXT
    );
    """,
    # ---- the status record
    """
    CREATE TABLE IF NOT EXISTS status_probe (
        component  TEXT NOT NULL,
        at         INTEGER NOT NULL,
        state      TEXT NOT NULL,
        latency_ms INTEGER NOT NULL,
        code       TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (component, at)
    );

    CREATE TABLE IF NOT EXISTS status_daily (
        component TEXT NOT NULL,
        day       TEXT NOT NULL,
        checks    INTEGER NOT NULL DEFAULT 0,
        ok        INTEGER NOT NULL DEFAULT 0,
        degraded  INTEGER NOT NULL DEFAULT 0,
        down      INTEGER NOT NULL DEFAULT 0,
        sum_ms    INTEGER NOT NULL DEFAULT 0,
        max_ms    INTEGER NOT NULL DEFAULT 0,
        hist      TEXT NOT NULL DEFAULT '[]',
        PRIMARY KEY (component, day)
    );

    CREATE TABLE IF NOT EXISTS status_incident (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        component   TEXT NOT NULL,
        started_at  INTEGER NOT NULL,
        resolved_at INTEGER,
        severity    TEXT NOT NULL,
        title       TEXT NOT NULL
    );
    """,
    # ---- the mirror's own bookkeeping
    """
    CREATE TABLE IF NOT EXISTS mirror_state (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mirror_outbox (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        kind       TEXT NOT NULL,
        payload    TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        attempts   INTEGER NOT NULL DEFAULT 0,
        last_error TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_mirror_outbox_id ON mirror_outbox(id);
    """,
)

#: Bumped when ``SCHEMA`` changes shape; a mirror refuses to run on a lower version so a
#: half-applied schema cannot look fine while losing writes.
SCHEMA_VERSION = "4"


def split(script: str) -> list[str]:
    """The statements of one schema block (no trigger or string literal holds a ``;``)."""
    return [part.strip() for part in script.split(";") if part.strip()]
