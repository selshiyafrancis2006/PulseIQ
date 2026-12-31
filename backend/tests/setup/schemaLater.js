// The later half of the test schema; see globalSetup.js.
const path = require('path');

module.exports = async function applyLaterSchema(client) {

    await client.query(`
            CREATE TABLE IF NOT EXISTS custom_metrics (
                id BIGSERIAL PRIMARY KEY,
                host_id INTEGER NOT NULL
                    REFERENCES hosts(id) ON DELETE CASCADE,
                sample_id UUID NOT NULL,
                metric_name VARCHAR(100) NOT NULL,
                value DOUBLE PRECISION NOT NULL,
                unit VARCHAR(32),
                tags JSONB NOT NULL DEFAULT '{}'::jsonb,
                collected_at TIMESTAMPTZ NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                CONSTRAINT custom_metrics_name_check
                    CHECK (metric_name ~ '^[a-zA-Z][a-zA-Z0-9_.-]{0,99}$'),
                CONSTRAINT custom_metrics_tags_check
                    CHECK (jsonb_typeof(tags) = 'object'),
                CONSTRAINT custom_metrics_sample_unique
                    UNIQUE (host_id, sample_id, metric_name, tags)
            );

            CREATE INDEX IF NOT EXISTS idx_custom_metrics_host_collected
                ON custom_metrics (host_id, collected_at DESC);

            CREATE INDEX IF NOT EXISTS idx_custom_metrics_host_name_collected
                ON custom_metrics (host_id, metric_name, collected_at DESC);
        `);
    await client.query(`
-- Generic raw metric observations: one row per metric per sample.
CREATE TABLE IF NOT EXISTS metric_observations (
    id BIGSERIAL PRIMARY KEY,
    host_id INTEGER NOT NULL
        REFERENCES hosts(id) ON DELETE CASCADE,
    sample_id UUID NOT NULL,
    metric_name VARCHAR(100) NOT NULL,
    value DOUBLE PRECISION NOT NULL,
    unit VARCHAR(32),
    tags JSONB NOT NULL DEFAULT '{}'::jsonb,
    collected_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT metric_observations_name_check
        CHECK (metric_name ~ '^[a-zA-Z][a-zA-Z0-9_.-]{0,99}$'),

    CONSTRAINT metric_observations_value_check
        CHECK (
            value > '-Infinity'::DOUBLE PRECISION
            AND value < 'Infinity'::DOUBLE PRECISION
        ),

    CONSTRAINT metric_observations_tags_check
        CHECK (jsonb_typeof(tags) = 'object'),

    CONSTRAINT metric_observations_sample_unique
        UNIQUE (host_id, sample_id, metric_name, tags)
);

CREATE INDEX IF NOT EXISTS idx_metric_observations_host_collected
    ON metric_observations (host_id, collected_at DESC);

CREATE INDEX IF NOT EXISTS idx_metric_observations_host_name_collected
    ON metric_observations (host_id, metric_name, collected_at DESC);


-- Generic five-minute metric rollups.
CREATE TABLE IF NOT EXISTS metric_rollups_5m_generic (
    id BIGSERIAL PRIMARY KEY,
    host_id INTEGER NOT NULL
        REFERENCES hosts(id) ON DELETE CASCADE,
    metric_name VARCHAR(100) NOT NULL,
    unit VARCHAR(32),
    tags JSONB NOT NULL DEFAULT '{}'::jsonb,
    bucket_start TIMESTAMPTZ NOT NULL,
    value_avg DOUBLE PRECISION,
    value_min DOUBLE PRECISION,
    value_max DOUBLE PRECISION,
    sample_count INTEGER NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT metric_rollups_5m_generic_name_check
        CHECK (metric_name ~ '^[a-zA-Z][a-zA-Z0-9_.-]{0,99}$'),

    CONSTRAINT metric_rollups_5m_generic_tags_check
        CHECK (jsonb_typeof(tags) = 'object'),

    CONSTRAINT metric_rollups_5m_generic_count_check
        CHECK (sample_count > 0),

    CONSTRAINT metric_rollups_5m_generic_bucket_unique
        UNIQUE NULLS NOT DISTINCT
        (host_id, metric_name, unit, tags, bucket_start)
);

CREATE INDEX IF NOT EXISTS idx_metric_rollups_5m_generic_host_metric_bucket
    ON metric_rollups_5m_generic
    (host_id, metric_name, bucket_start DESC);


-- Generic hourly metric rollups.
CREATE TABLE IF NOT EXISTS metric_rollups_1h_generic (
    id BIGSERIAL PRIMARY KEY,
    host_id INTEGER NOT NULL
        REFERENCES hosts(id) ON DELETE CASCADE,
    metric_name VARCHAR(100) NOT NULL,
    unit VARCHAR(32),
    tags JSONB NOT NULL DEFAULT '{}'::jsonb,
    bucket_start TIMESTAMPTZ NOT NULL,
    value_avg DOUBLE PRECISION,
    value_min DOUBLE PRECISION,
    value_max DOUBLE PRECISION,
    sample_count INTEGER NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT metric_rollups_1h_generic_name_check
        CHECK (metric_name ~ '^[a-zA-Z][a-zA-Z0-9_.-]{0,99}$'),

    CONSTRAINT metric_rollups_1h_generic_tags_check
        CHECK (jsonb_typeof(tags) = 'object'),

    CONSTRAINT metric_rollups_1h_generic_count_check
        CHECK (sample_count > 0),

    CONSTRAINT metric_rollups_1h_generic_bucket_unique
        UNIQUE NULLS NOT DISTINCT
        (host_id, metric_name, unit, tags, bucket_start)
);

CREATE INDEX IF NOT EXISTS idx_metric_rollups_1h_generic_host_metric_bucket
    ON metric_rollups_1h_generic
    (host_id, metric_name, bucket_start DESC);
        `);

    await client.query(`
            ALTER TABLE anomalies
                ADD COLUMN IF NOT EXISTS bucket_start TIMESTAMPTZ;

            CREATE UNIQUE INDEX IF NOT EXISTS idx_anomalies_host_metric_bucket
                ON anomalies (host_id, metric_name, bucket_start)
                WHERE bucket_start IS NOT NULL;

            CREATE TABLE IF NOT EXISTS anomaly_detection_buckets (
                host_id INTEGER NOT NULL
                    REFERENCES hosts(id) ON DELETE CASCADE,
                metric_name VARCHAR(50) NOT NULL,
                bucket_start TIMESTAMPTZ NOT NULL,
                processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (host_id, metric_name, bucket_start)
            );

            CREATE INDEX IF NOT EXISTS idx_anomaly_detection_buckets_processed
                ON anomaly_detection_buckets (processed_at);
        `);

    // Anomaly detection quality (migrations/20261204_anomaly_detection_quality.sql)
    await client.query(`
-- 1. One baseline per (host, metric, season slot).
--    season_type 'overall'      -> season_key 0
--    season_type 'hour_of_day'  -> season_key 0..23   (UTC hour)
--    season_type 'hour_of_week' -> season_key 0..167  (UTC day of week * 24 + hour, Sunday = 0)
ALTER TABLE metric_baselines
    ADD COLUMN IF NOT EXISTS season_type VARCHAR(16) NOT NULL DEFAULT 'overall',
    ADD COLUMN IF NOT EXISTS season_key SMALLINT NOT NULL DEFAULT 0;

DO $anomaly_quality$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'metric_baselines_season_check'
          AND conrelid = 'public.metric_baselines'::regclass
    ) THEN
        ALTER TABLE metric_baselines
            ADD CONSTRAINT metric_baselines_season_check
            CHECK (
                (season_type = 'overall'      AND season_key = 0)
             OR (season_type = 'hour_of_day'  AND season_key BETWEEN 0 AND 23)
             OR (season_type = 'hour_of_week' AND season_key BETWEEN 0 AND 167)
            );
    END IF;
END
$anomaly_quality$;

ALTER TABLE metric_baselines
    DROP CONSTRAINT IF EXISTS metric_baselines_host_id_metric_name_key;

CREATE UNIQUE INDEX IF NOT EXISTS idx_metric_baselines_slot
    ON metric_baselines (host_id, metric_name, season_type, season_key);

-- 2. Severity, source and incident end on anomalies.
--    ended_at is the end of the last anomalous bucket in the incident.
--    source is 'fast' (5-minute path) until the hourly pass confirms it.
ALTER TABLE anomalies
    ADD COLUMN IF NOT EXISTS severity VARCHAR(10) NOT NULL DEFAULT 'warning',
    ADD COLUMN IF NOT EXISTS source VARCHAR(10) NOT NULL DEFAULT 'hourly',
    ADD COLUMN IF NOT EXISTS ended_at TIMESTAMPTZ;

DO $anomaly_quality$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'anomalies_severity_check'
          AND conrelid = 'public.anomalies'::regclass
    ) THEN
        ALTER TABLE anomalies
            ADD CONSTRAINT anomalies_severity_check
            CHECK (severity IN ('warning', 'critical'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'anomalies_source_check'
          AND conrelid = 'public.anomalies'::regclass
    ) THEN
        ALTER TABLE anomalies
            ADD CONSTRAINT anomalies_source_check
            CHECK (source IN ('fast', 'hourly'));
    END IF;
END
$anomaly_quality$;

-- Existing rows: derive severity from the score with the default critical
-- threshold (5) and treat each old row as a one-hour incident.
UPDATE anomalies
SET severity = 'critical'
WHERE severity = 'warning'
  AND ABS(deviation_score) >= 5;

UPDATE anomalies
SET ended_at = bucket_start + INTERVAL '1 hour'
WHERE ended_at IS NULL
  AND bucket_start IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_anomalies_host_metric_ended
    ON anomalies (host_id, metric_name, ended_at DESC)
    WHERE bucket_start IS NOT NULL;
        `);

    await client.query(`
-- Anomaly lifecycle (acknowledge / expected / not an anomaly), notification
-- tracking and per-series mutes. Safe to run more than once.

ALTER TABLE anomalies
  ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'open',
  ADD COLUMN IF NOT EXISTS status_updated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS notification_claimed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS status_updated_by INTEGER
    REFERENCES users(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'anomalies_status_check'
  ) THEN
    ALTER TABLE anomalies
      ADD CONSTRAINT anomalies_status_check
      CHECK (status IN ('open', 'acknowledged', 'expected', 'not_anomaly'));
  END IF;
END $$;

-- notified_at is NULL until the notification dispatcher has looked at a row.
-- Rows that already exist are marked as handled once, so deploying this does
-- not send notifications for old anomalies.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'anomalies'
      AND column_name = 'notified_at'
  ) THEN
    ALTER TABLE anomalies ADD COLUMN notified_at TIMESTAMPTZ;
    UPDATE anomalies SET notified_at = NOW();
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_anomalies_pending_notification
  ON anomalies (id)
  WHERE notified_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_anomalies_host_metric_timestamp
  ON anomalies (host_id, metric_name, timestamp DESC);

-- A mute silences notifications for one series (host + metric, plus service
-- and route for APM). The anomalies are still recorded and listed.
-- service_name and route are '' when not applicable.
CREATE TABLE IF NOT EXISTS anomaly_mutes (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  host_id INTEGER NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
  metric_name VARCHAR(50) NOT NULL,
  service_name VARCHAR(255) NOT NULL DEFAULT '',
  route VARCHAR(255) NOT NULL DEFAULT '',
  muted_until TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (host_id, metric_name, service_name, route)
);

CREATE INDEX IF NOT EXISTS idx_anomaly_mutes_user_until
  ON anomaly_mutes (user_id, muted_until);
        `);

    // APM route metric baselines (migrations/20261205_apm_route_metric_baselines.sql)
    await client.query(`CREATE TABLE IF NOT EXISTS apm_route_metric_baselines (
    host_id INTEGER NOT NULL
        REFERENCES hosts(id) ON DELETE CASCADE,
    service_name VARCHAR(255) NOT NULL DEFAULT '',
    route VARCHAR(255) NOT NULL,
    metric_name VARCHAR(50) NOT NULL,
    season_type VARCHAR(16) NOT NULL DEFAULT 'overall',
    season_key SMALLINT NOT NULL DEFAULT 0,
    median_value DOUBLE PRECISION NOT NULL,
    mad DOUBLE PRECISION NOT NULL DEFAULT 0,
    robust_stddev DOUBLE PRECISION NOT NULL,
    sample_count INTEGER NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT apm_route_metric_baselines_metric_check
        CHECK (metric_name IN (
            'apm_p95_ms',
            'apm_error_rate',
            'apm_throughput_drop'
        )),
    CONSTRAINT apm_route_metric_baselines_season_check
        CHECK (
            (season_type = 'overall' AND season_key = 0)
            OR
            (season_type = 'hour_of_day' AND season_key BETWEEN 0 AND 23)
        ),
    CONSTRAINT apm_route_metric_baselines_sample_check
        CHECK (sample_count > 0),
    CONSTRAINT apm_route_metric_baselines_values_check
        CHECK (
            median_value > '-Infinity'::DOUBLE PRECISION
            AND median_value < 'Infinity'::DOUBLE PRECISION
            AND mad >= 0
            AND robust_stddev > 0
            AND robust_stddev < 'Infinity'::DOUBLE PRECISION
        ),
    PRIMARY KEY (
        host_id,
        service_name,
        route,
        metric_name,
        season_type,
        season_key
    )
);

CREATE INDEX IF NOT EXISTS idx_apm_route_metric_baselines_lookup
    ON apm_route_metric_baselines (
        host_id,
        metric_name,
        season_type,
        season_key
    );
        `);
    await client.query(`
            CREATE TABLE IF NOT EXISTS job_runs (
                job_name TEXT PRIMARY KEY,
                last_success_at TIMESTAMPTZ,
                last_failure_at TIMESTAMPTZ,
                last_error TEXT,
                consecutive_failures INTEGER NOT NULL DEFAULT 0
            )
        `);

    await client.query(`
            CREATE TABLE IF NOT EXISTS metric_rollup_alert_state (
                job_name TEXT PRIMARY KEY,
                is_stale BOOLEAN NOT NULL DEFAULT FALSE,
                pending_event JSONB,
                last_transition_at TIMESTAMPTZ,
                last_notified_at TIMESTAMPTZ,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
        `);
    await client.query(`CREATE TABLE IF NOT EXISTS monitor_notification_settings (
    monitor_id INTEGER PRIMARY KEY
        REFERENCES monitors(id) ON DELETE CASCADE,
    routing_mode VARCHAR(10) NOT NULL DEFAULT 'ALL'
        CHECK (routing_mode IN ('ALL', 'SELECTED')),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS monitor_notification_channels (
    monitor_id INTEGER NOT NULL
        REFERENCES monitors(id) ON DELETE CASCADE,
    channel_id INTEGER NOT NULL
        REFERENCES notification_channels(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (monitor_id, channel_id)
);

CREATE INDEX IF NOT EXISTS idx_monitor_notification_channels_channel
    ON monitor_notification_channels (channel_id);
        `);
    await client.query(`
ALTER TABLE monitor_alert_state
    ADD COLUMN IF NOT EXISTS outage_started_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS escalation_stage SMALLINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS escalation_paused_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS escalation_paused_seconds INTEGER NOT NULL DEFAULT 0;

DO $migration$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'monitor_alert_state_escalation_stage_check'
          AND conrelid = 'public.monitor_alert_state'::regclass
    ) THEN
        ALTER TABLE monitor_alert_state
            ADD CONSTRAINT monitor_alert_state_escalation_stage_check
            CHECK (escalation_stage BETWEEN 0 AND 5);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'monitor_alert_state_escalation_paused_seconds_check'
          AND conrelid = 'public.monitor_alert_state'::regclass
    ) THEN
        ALTER TABLE monitor_alert_state
            ADD CONSTRAINT monitor_alert_state_escalation_paused_seconds_check
            CHECK (escalation_paused_seconds >= 0);
    END IF;
END
$migration$;

CREATE TABLE IF NOT EXISTS monitor_escalation_stages (
    id BIGSERIAL PRIMARY KEY,
    monitor_id INTEGER NOT NULL
        REFERENCES monitors(id) ON DELETE CASCADE,
    stage_number SMALLINT NOT NULL
        CHECK (stage_number BETWEEN 1 AND 5),
    delay_minutes INTEGER NOT NULL
        CHECK (delay_minutes BETWEEN 1 AND 10080),
    routing_mode VARCHAR(10) NOT NULL DEFAULT 'ALL'
        CHECK (routing_mode IN ('ALL', 'SELECTED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT monitor_escalation_stages_monitor_stage_unique
        UNIQUE (monitor_id, stage_number),
    CONSTRAINT monitor_escalation_stages_id_monitor_unique
        UNIQUE (id, monitor_id)
);

CREATE TABLE IF NOT EXISTS monitor_escalation_stage_channels (
    stage_id BIGINT NOT NULL
        REFERENCES monitor_escalation_stages(id) ON DELETE CASCADE,
    channel_id INTEGER NOT NULL
        REFERENCES notification_channels(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (stage_id, channel_id)
);

CREATE INDEX IF NOT EXISTS idx_monitor_escalation_stages_monitor
    ON monitor_escalation_stages (monitor_id, stage_number);

CREATE INDEX IF NOT EXISTS idx_monitor_escalation_stage_channels_channel
    ON monitor_escalation_stage_channels (channel_id);
        `);
    await client.query(`
            ALTER TABLE alerts
                ADD COLUMN IF NOT EXISTS rule_id INTEGER,
                ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ,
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
        `);

    // Rule severity and alert resolution (diagnostic)
    const alertRuleMigrationPath = path.join(
        __dirname,
        '../../migrations/20261215_alert_rule_correctness.sql'
    );
    const alertRuleMigration = require('fs').readFileSync(alertRuleMigrationPath, 'utf8');

    console.log('[MIGRATION DIAGNOSTIC]', {
        length: alertRuleMigration.length,
        firstCharacters: JSON.stringify(alertRuleMigration.slice(0, 120)),
        firstLine: alertRuleMigration.split(/\r?\n/)[0]
    });

    try {
        await client.query(alertRuleMigration);
        console.log('[MIGRATION DIAGNOSTIC] SUCCESS');
    } catch (error) {
        console.error('[MIGRATION DIAGNOSTIC] FAILURE', error.message, error.position);
        throw error;
    }

    // Durable alert notifications and history indexes (migrations/20261215_alert_thresholds_tier2.sql)
    await client.query(require('fs').readFileSync(
        path.join(__dirname, '../../migrations/20261215_alert_thresholds_tier2.sql'),
        'utf8'
    ));

    // Warning/critical thresholds, recovery, time-based duration, routing, no data (migrations/20261216_alert_thresholds_tier3.sql)
    await client.query(require('fs').readFileSync(
        path.join(__dirname, '../../migrations/20261216_alert_thresholds_tier3.sql'),
        'utf8'
    ));

    // Lowercase severity, history indexes and alert timeline (migrations/20261217_alert_history_tier2.sql)
    await client.query(require('fs').readFileSync(
        path.join(__dirname, '../../migrations/20261217_alert_history_tier2.sql'),
        'utf8'
    ));

    // Ack notes, undo, rule snapshots and delivery links (migrations/20261218_alert_history_tier3.sql)
    await client.query(require('fs').readFileSync(
        path.join(__dirname, '../../migrations/20261218_alert_history_tier3.sql'),
        'utf8'
    ));

    // Process alert maintenance notification state (migrations/20261219_process_alert_maintenance.sql)
    await client.query(require('fs').readFileSync(
        path.join(__dirname, '../../migrations/20261219_process_alert_maintenance.sql'),
        'utf8'
    ));

    // Maintenance window history (migrations/20261219_maintenance_window_history.sql)
    await client.query(require('fs').readFileSync(
        path.join(__dirname, '../../migrations/20261219_maintenance_window_history.sql'),
        'utf8'
    ));

    // Host windows and recurring schedules
    await client.query(require('fs').readFileSync(
        path.join(__dirname, '../../migrations/20261220_maintenance_hosts_and_schedules.sql'),
        'utf8'
    ));

    // User-defined Service Health groups.
    await client.query(require('fs').readFileSync(
        path.join(__dirname, '../../migrations/20261221_service_groups.sql'),
        'utf8'
    ));

    // Service group alert state.
    await client.query(require('fs').readFileSync(
        path.join(__dirname, '../../migrations/20261222_service_group_alerts.sql'),
        'utf8'
    ));
    // Service Health rollup minute coverage.
    await client.query(require('fs').readFileSync(
        path.join(__dirname, '../../migrations/20261223_service_health_rollup_minute_mask.sql'),
        'utf8'
    ));


    // Members behind each announced service group problem.
    await client.query(require('fs').readFileSync(
        path.join(__dirname, '../../migrations/20261224_service_group_alert_causes.sql'),
        'utf8'
    ));

    // Log pagination index.
    await client.query(require('fs').readFileSync(
        path.join(__dirname, '../../migrations/20261225_logs_pagination_index.sql'),
        'utf8'
    ));

    // Log ingestion columns.
    await client.query(require('fs').readFileSync(
        path.join(__dirname, '../../migrations/20261226_logs_ingestion.sql'),
        'utf8'
    ));

    // Status page public names, groups and ordering.
    await client.query(require('fs').readFileSync(
        path.join(__dirname, '../../migrations/20261230_status_page_tier2.sql'),
        'utf8'
    ));

    // Status page branding, charts and subscribers.
    await client.query(require('fs').readFileSync(
        path.join(__dirname, '../../migrations/20261231_status_page_tier3.sql'),
        'utf8'
    ));

    // Team members and their roles.
    await client.query(require('fs').readFileSync(
        path.join(__dirname, '../../migrations/20270104_team_accounts.sql'),
        'utf8'
    ));

    // Single-use password reset tokens.
    await client.query(require('fs').readFileSync(
        path.join(__dirname, '../../migrations/20270101_password_reset.sql'),
        'utf8'
    ));
    // Two-factor columns, then row level security, which must come last so
    // that it covers every table.
    for (const file of ['20270106_two_factor.sql', '20270107_row_level_security.sql']) {
        await client.query(require('fs').readFileSync(
            path.join(__dirname, '../../migrations', file),
            'utf8'
        ));
    }
};
