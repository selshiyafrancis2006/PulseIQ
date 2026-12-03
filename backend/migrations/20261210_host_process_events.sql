CREATE TABLE IF NOT EXISTS host_process_events (
    id BIGSERIAL PRIMARY KEY,
    host_id INTEGER NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
    event_id UUID NOT NULL,
    event_type VARCHAR(32) NOT NULL CHECK (
        event_type IN ('PROCESS_STARTED', 'PROCESS_EXITED')
    ),
    pid BIGINT NOT NULL CHECK (pid >= 0),
    name VARCHAR(255) NOT NULL,
    started_at TIMESTAMPTZ,
    occurred_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT host_process_events_event_unique UNIQUE (host_id, event_id)
);

CREATE INDEX IF NOT EXISTS idx_host_process_events_host_time
    ON host_process_events (host_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_host_process_events_host_pid_time
    ON host_process_events (host_id, pid, occurred_at DESC);