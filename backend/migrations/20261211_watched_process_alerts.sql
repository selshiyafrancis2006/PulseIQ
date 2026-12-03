BEGIN;

ALTER TABLE alerts
    ADD COLUMN IF NOT EXISTS process_name VARCHAR(255),
    ADD COLUMN IF NOT EXISTS process_pid BIGINT,
    ADD COLUMN IF NOT EXISTS process_started_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_alerts_process_open
    ON alerts (host_id, process_pid, timestamp DESC)
    WHERE process_pid IS NOT NULL AND resolved_at IS NULL;

CREATE TABLE IF NOT EXISTS watched_process_rules (
    id BIGSERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    host_id INTEGER REFERENCES hosts(id) ON DELETE CASCADE,
    process_name VARCHAR(255) NOT NULL,
    metric_name VARCHAR(16) NOT NULL
        CHECK (metric_name IN ('cpu', 'memory_mb')),
    operator VARCHAR(5) NOT NULL
        CHECK (operator IN ('>', '>=', '<', '<=')),
    threshold DOUBLE PRECISION NOT NULL
        CHECK (
            threshold >= 0
            AND threshold < 'Infinity'::DOUBLE PRECISION
        ),
    duration INTEGER NOT NULL DEFAULT 1
        CHECK (duration BETWEEN 1 AND 120),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT watched_process_rules_name_not_empty
        CHECK (length(trim(process_name)) BETWEEN 1 AND 255)
);

CREATE INDEX IF NOT EXISTS idx_watched_process_rules_user_active
    ON watched_process_rules (user_id, is_active);

CREATE INDEX IF NOT EXISTS idx_watched_process_rules_host_active
    ON watched_process_rules (host_id, is_active);

CREATE TABLE IF NOT EXISTS process_alert_rule_states (
    id BIGSERIAL PRIMARY KEY,
    host_id INTEGER NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
    rule_id BIGINT NOT NULL
        REFERENCES watched_process_rules(id) ON DELETE CASCADE,
    pid BIGINT NOT NULL CHECK (pid >= 0),
    started_at TIMESTAMPTZ,
    consecutive_breaches INTEGER NOT NULL DEFAULT 0
        CHECK (consecutive_breaches >= 0),
    is_breaching BOOLEAN NOT NULL DEFAULT FALSE,
    last_value DOUBLE PRECISION,
    open_alert_id INTEGER REFERENCES alerts(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT process_alert_rule_states_identity
        UNIQUE NULLS NOT DISTINCT (host_id, rule_id, pid, started_at)
);

CREATE INDEX IF NOT EXISTS idx_process_alert_rule_states_open
    ON process_alert_rule_states (host_id, rule_id)
    WHERE is_breaching = TRUE;

COMMIT;