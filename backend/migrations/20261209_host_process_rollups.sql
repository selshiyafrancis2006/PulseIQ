-- Hourly aggregates for short-term host process history.
-- started_at_key provides a non-null identity for processes without start time.

CREATE TABLE IF NOT EXISTS host_process_rollups_1h (
    host_id INTEGER NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
    bucket_start TIMESTAMPTZ NOT NULL,
    pid BIGINT NOT NULL CHECK (pid >= 0),
    started_at TIMESTAMPTZ,
    started_at_key TIMESTAMPTZ NOT NULL DEFAULT 'epoch'::timestamptz,
    name VARCHAR(255) NOT NULL,
    avg_cpu DOUBLE PRECISION NOT NULL,
    max_cpu DOUBLE PRECISION NOT NULL,
    avg_memory_mb DOUBLE PRECISION NOT NULL,
    max_memory_mb INTEGER NOT NULL,
    sample_count INTEGER NOT NULL CHECK (sample_count > 0),
    first_seen TIMESTAMPTZ NOT NULL,
    last_seen TIMESTAMPTZ NOT NULL,

    CONSTRAINT host_process_rollups_1h_unique
        UNIQUE (host_id, bucket_start, pid, started_at_key)
);

CREATE INDEX IF NOT EXISTS idx_host_process_rollups_host_bucket
    ON host_process_rollups_1h (host_id, bucket_start DESC);

CREATE INDEX IF NOT EXISTS idx_host_process_rollups_host_pid_bucket
    ON host_process_rollups_1h (host_id, pid, bucket_start DESC);
