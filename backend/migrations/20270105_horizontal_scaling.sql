-- Shared state for running more than one backend instance. Safe to run again.

-- Rate limit counters. UNLOGGED: losing them in a database crash is harmless,
-- and it keeps the write on every limited request cheap.
CREATE UNLOGGED TABLE IF NOT EXISTS rate_limit_hits (
    key TEXT PRIMARY KEY,
    hits INTEGER NOT NULL,
    reset_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_hits_reset_at
    ON rate_limit_hits (reset_at);

-- The last schedule tick each background job ran for, so that a tick runs on
-- one instance only.
CREATE TABLE IF NOT EXISTS job_leases (
    job_name TEXT PRIMARY KEY,
    last_slot BIGINT NOT NULL
);
