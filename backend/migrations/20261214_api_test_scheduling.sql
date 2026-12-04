-- API test scheduling, failure notifications and trend statistics.
ALTER TABLE api_tests
    ADD COLUMN IF NOT EXISTS schedule_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS interval_seconds INTEGER NOT NULL DEFAULT 300
        CHECK (interval_seconds BETWEEN 60 AND 86400),
    ADD COLUMN IF NOT EXISTS next_run_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS notify_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS failure_threshold INTEGER NOT NULL DEFAULT 1
        CHECK (failure_threshold BETWEEN 1 AND 10),
    ADD COLUMN IF NOT EXISTS consecutive_failures INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS is_failing BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS failure_notified BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_api_tests_due
    ON api_tests (next_run_at)
    WHERE schedule_enabled;

ALTER TABLE api_test_runs
    ADD COLUMN IF NOT EXISTS trigger_type VARCHAR(10) NOT NULL DEFAULT 'manual'
        CHECK (trigger_type IN ('manual', 'schedule'));

CREATE TABLE IF NOT EXISTS api_test_run_hourly (
    api_test_id INTEGER NOT NULL
        REFERENCES api_tests(id) ON DELETE CASCADE,
    bucket TIMESTAMPTZ NOT NULL,
    total_runs INTEGER NOT NULL,
    passed_runs INTEGER NOT NULL,
    duration_sum_ms BIGINT NOT NULL,
    duration_max_ms INTEGER NOT NULL,
    PRIMARY KEY (api_test_id, bucket)
);

-- Seed statistics from the runs that already exist (safe to repeat).
INSERT INTO api_test_run_hourly
    (api_test_id, bucket, total_runs, passed_runs, duration_sum_ms, duration_max_ms)
SELECT api_test_id,
       date_trunc('hour', started_at, 'UTC'),
       COUNT(*),
       COUNT(*) FILTER (WHERE status = 'passed'),
       COALESCE(SUM(duration_ms), 0),
       COALESCE(MAX(duration_ms), 0)
FROM api_test_runs
GROUP BY 1, 2
ON CONFLICT (api_test_id, bucket) DO NOTHING;
