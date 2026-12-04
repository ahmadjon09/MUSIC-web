-- The uptime record: what was measured, and when.
--
-- Only measurements are stored. A day with no samples stays empty and is shown
-- as "no data"; nothing is ever filled in to make the page look healthy.

-- Every raw sample, kept for two days. It feeds the 24-hour latency chart and
-- the "right now" state.
CREATE TABLE status_probe (
    id         BIGSERIAL PRIMARY KEY,
    component  TEXT NOT NULL,
    at         BIGINT NOT NULL,
    state      TEXT NOT NULL,
    latency_ms BIGINT NOT NULL,
    code       TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_status_probe_time ON status_probe(component, at);

-- One row per component per day: check counts by state, the latency sum, the
-- slowest check and a coarse histogram for the percentiles.
CREATE TABLE status_daily (
    component TEXT NOT NULL,
    day       TEXT NOT NULL,
    checks    INTEGER NOT NULL DEFAULT 0,
    ok        INTEGER NOT NULL DEFAULT 0,
    degraded  INTEGER NOT NULL DEFAULT 0,
    down      INTEGER NOT NULL DEFAULT 0,
    sum_ms    BIGINT NOT NULL DEFAULT 0,
    max_ms    BIGINT NOT NULL DEFAULT 0,
    hist      TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (component, day)
);

-- A stretch of time in which a component was not doing its job.
CREATE TABLE status_incident (
    id          BIGSERIAL PRIMARY KEY,
    component   TEXT NOT NULL,
    started_at  BIGINT NOT NULL,
    resolved_at BIGINT,
    severity    TEXT NOT NULL,
    title       TEXT NOT NULL
);
CREATE INDEX idx_status_incident_time ON status_incident(started_at);

-- Small pieces of state the status record needs: the last probe, and so on.
CREATE TABLE status_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- When this process last started. A hole in the samples is a deploy or a crash.
CREATE TABLE server_restart (
    id         BIGSERIAL PRIMARY KEY,
    started_at BIGINT NOT NULL
);
