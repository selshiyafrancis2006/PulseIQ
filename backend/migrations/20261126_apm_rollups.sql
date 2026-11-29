BEGIN;

CREATE INDEX IF NOT EXISTS idx_traces_host_route_timestamp
    ON traces (host_id, route, timestamp DESC);

CREATE TABLE IF NOT EXISTS apm_rollups (
    id BIGSERIAL PRIMARY KEY,
    host_id INTEGER NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
    bucket_start TIMESTAMPTZ NOT NULL,
    method VARCHAR(10) NOT NULL,
    route VARCHAR(255) NOT NULL,
    service VARCHAR(100),
    request_count BIGINT NOT NULL DEFAULT 0,
    duration_count BIGINT NOT NULL DEFAULT 0,
    duration_sum_ms BIGINT NOT NULL DEFAULT 0,
    max_duration_ms INTEGER,
    error_count BIGINT NOT NULL DEFAULT 0,
    client_error_count BIGINT NOT NULL DEFAULT 0,
    latency_histogram JSONB NOT NULL DEFAULT '{}'::jsonb,
    CONSTRAINT apm_rollups_histogram_object
        CHECK (jsonb_typeof(latency_histogram) = 'object'),
    CONSTRAINT uq_apm_rollups_bucket UNIQUE NULLS NOT DISTINCT (host_id, bucket_start, method, route, service)
);

CREATE INDEX IF NOT EXISTS idx_apm_rollups_host_bucket
    ON apm_rollups (host_id, bucket_start DESC);

CREATE INDEX IF NOT EXISTS idx_apm_rollups_host_route_bucket
    ON apm_rollups (host_id, route, bucket_start DESC);

COMMIT;