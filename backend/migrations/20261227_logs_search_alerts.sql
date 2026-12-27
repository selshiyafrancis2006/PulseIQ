-- Substring search over message, service, source and endpoint. The expression
-- must stay the same as SEARCH_TEXT in logs.service.js.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS idx_logs_search_trgm ON logs USING gin ((
    COALESCE(message, '') || E'\n' || COALESCE(service, '') || E'\n' ||
    COALESCE(source, '') || E'\n' || COALESCE(endpoint, '')
) gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_logs_attributes
    ON logs USING gin (attributes jsonb_path_ops);

CREATE INDEX IF NOT EXISTS idx_logs_user_trace
    ON logs (user_id, trace_id) WHERE trace_id IS NOT NULL;

-- A message with its variable parts replaced, so that similar errors group.
CREATE OR REPLACE FUNCTION log_pattern(message TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $log_pattern$
    SELECT regexp_replace(regexp_replace(regexp_replace(regexp_replace(
        left(COALESCE(message, ''), 500),
        '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', '<uuid>', 'gi'),
        '"[^"]*"', '"<str>"', 'g'),
        '\m(?=[a-f]*[0-9])[0-9a-f]{8,}\M', '<hex>', 'gi'),
        '[0-9]+(\.[0-9]+)*', '<n>', 'g')
$log_pattern$;

-- "More than <threshold> matching logs in <window_minutes> minutes".
CREATE TABLE IF NOT EXISTS log_alert_rules (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    filters JSONB NOT NULL DEFAULT '{}'::jsonb,
    threshold INTEGER NOT NULL CHECK (threshold >= 0),
    window_minutes INTEGER NOT NULL CHECK (window_minutes BETWEEN 1 AND 60),
    firing BOOLEAN NOT NULL DEFAULT FALSE,
    -- FALSE while the alert was held back by a maintenance window.
    notified BOOLEAN NOT NULL DEFAULT FALSE,
    last_count INTEGER,
    last_evaluated_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_log_alert_rules_user
    ON log_alert_rules (user_id);
