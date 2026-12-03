-- Raw per-process samples for short-term process history.
-- Identity is host + collection timestamp + PID so same-name
-- processes remain distinct.

CREATE TABLE IF NOT EXISTS host_process_samples (
    host_id INTEGER NOT NULL
        REFERENCES hosts(id) ON DELETE CASCADE,
    collected_at TIMESTAMPTZ NOT NULL,
    pid BIGINT NOT NULL CHECK (pid >= 0),
    name VARCHAR(255) NOT NULL,
    cpu DOUBLE PRECISION NOT NULL CHECK (
        cpu >= 0
        AND cpu < 'Infinity'::DOUBLE PRECISION
    ),
    memory_mb INTEGER NOT NULL CHECK (memory_mb >= 0),
    started_at TIMESTAMPTZ,

    CONSTRAINT host_process_samples_unique
        PRIMARY KEY (host_id, collected_at, pid)
);

CREATE INDEX IF NOT EXISTS idx_host_process_samples_host_time
    ON host_process_samples (host_id, collected_at DESC);

CREATE INDEX IF NOT EXISTS idx_host_process_samples_host_pid_time
    ON host_process_samples (host_id, pid, collected_at DESC);