-- APM Phase 5: real tracing (trace ids, spans, grouped exceptions).

ALTER TABLE traces
    ADD COLUMN IF NOT EXISTS trace_id VARCHAR(32),
    ADD COLUMN IF NOT EXISTS span_id VARCHAR(16),
    ADD COLUMN IF NOT EXISTS parent_span_id VARCHAR(16);

CREATE INDEX IF NOT EXISTS idx_traces_host_trace_id
    ON traces (host_id, trace_id)
    WHERE trace_id IS NOT NULL;

-- One row per span. Rows are only written for traces the agent kept
-- (tail sampling), so there is no foreign key to traces.
CREATE TABLE IF NOT EXISTS spans (
    id BIGSERIAL PRIMARY KEY,
    host_id INTEGER NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
    trace_id VARCHAR(32) NOT NULL,
    span_id VARCHAR(16) NOT NULL,
    parent_id VARCHAR(16),
    kind VARCHAR(10) NOT NULL
        CHECK (kind IN ('http', 'db', 'outbound', 'custom')),
    name VARCHAR(200) NOT NULL,
    duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
    start_offset_ms INTEGER NOT NULL CHECK (start_offset_ms >= 0),
    status VARCHAR(10) NOT NULL DEFAULT 'ok'
        CHECK (status IN ('ok', 'error')),
    attributes JSONB,
    timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (host_id, trace_id, span_id)
);

CREATE INDEX IF NOT EXISTS idx_spans_host_trace
    ON spans (host_id, trace_id);

CREATE INDEX IF NOT EXISTS idx_spans_timestamp
    ON spans (timestamp);

-- One row per captured exception; grouped by fingerprint for the error view.
CREATE TABLE IF NOT EXISTS trace_errors (
    id BIGSERIAL PRIMARY KEY,
    host_id INTEGER NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
    trace_id VARCHAR(32),
    fingerprint VARCHAR(40) NOT NULL,
    error_class VARCHAR(100) NOT NULL,
    message VARCHAR(1000) NOT NULL DEFAULT '',
    stack TEXT,
    method VARCHAR(10),
    route VARCHAR(255),
    timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_trace_errors_host_fingerprint
    ON trace_errors (host_id, fingerprint, timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_trace_errors_host_timestamp
    ON trace_errors (host_id, timestamp DESC);
