const { Client } = require('pg');

module.exports = async function globalSetup() {
    const dotenv = require('dotenv');
    const path = require('path');
    dotenv.config({ path: path.resolve(__dirname, '../../.env') });

    const baseDatabase = (process.env.DB_NAME || 'pulseiq').replace(/_test$/, '');
    const database = process.env.TEST_DB_NAME || (baseDatabase + '_test');

    if (!database.endsWith('_test')) {
        throw new Error(
            `Refusing schema setup for "${database}": database name must end with "_test".`
        );
    }
    const client = new Client({
        host: process.env.TEST_DB_HOST || process.env.DB_HOST || 'localhost',
        port: process.env.TEST_DB_PORT || process.env.DB_PORT || '5433',
        user: process.env.TEST_DB_USER || process.env.DB_USER || 'postgres',
        password:
            process.env.TEST_DB_PASSWORD ||
            process.env.POSTGRES_PASSWORD ||
            process.env.DB_PASSWORD,
        database,
    });

    try {
        await client.connect();

        await client.query(`
            ALTER TABLE metrics
                ADD COLUMN IF NOT EXISTS sample_id UUID,
                ADD COLUMN IF NOT EXISTS collected_at TIMESTAMPTZ;

            CREATE UNIQUE INDEX IF NOT EXISTS idx_metrics_host_sample_id_unique
                ON metrics (host_id, sample_id);

            CREATE INDEX IF NOT EXISTS idx_metrics_host_collected_at
                ON metrics (host_id, (COALESCE(collected_at, timestamp)) DESC);
        `);
        await client.query(`
            ALTER TABLE alerts
                ADD COLUMN IF NOT EXISTS acknowledged_at TIMESTAMPTZ,
                ADD COLUMN IF NOT EXISTS acknowledged_by INTEGER
                    REFERENCES users(id) ON DELETE SET NULL;
        `);
        await client.query(`
            ALTER TABLE monitor_events
                ADD COLUMN IF NOT EXISTS acknowledged_at TIMESTAMPTZ,
                ADD COLUMN IF NOT EXISTS acknowledged_by INTEGER
                    REFERENCES users(id) ON DELETE SET NULL;
        `);

        // APM rollup status-code histogram (migrations/20261202_apm_status_codes.sql)
        await client.query(`
ALTER TABLE apm_rollups
    ADD COLUMN IF NOT EXISTS status_code_counts JSONB NOT NULL DEFAULT '{}'::jsonb;

DO $apm_status$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'apm_rollups_status_code_counts_object'
          AND conrelid = 'public.apm_rollups'::regclass
    ) THEN
        ALTER TABLE apm_rollups
            ADD CONSTRAINT apm_rollups_status_code_counts_object
            CHECK (jsonb_typeof(status_code_counts) = 'object');
    END IF;
END $apm_status$;
        `);

        // APM tracing (migrations/20261201_apm_tracing.sql)
        await client.query(`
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
        `);

        await client.query(`
            ALTER TABLE monitor_results
                ADD COLUMN IF NOT EXISTS certificate_expires_at TIMESTAMPTZ,
                ADD COLUMN IF NOT EXISTS certificate_days_remaining INTEGER;
        `);

        await client.query(`
            CREATE TABLE IF NOT EXISTS monitor_certificate_alert_state (
                monitor_id INTEGER PRIMARY KEY
                    REFERENCES monitors(id) ON DELETE CASCADE,
                certificate_expires_at TIMESTAMPTZ,
                last_alert_level SMALLINT NOT NULL DEFAULT 0
                    CHECK (last_alert_level BETWEEN 0 AND 4),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );
        `);
        await client.query(`

ALTER TABLE monitors
    ADD COLUMN IF NOT EXISTS failure_threshold INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS monitor_type VARCHAR(10) NOT NULL DEFAULT 'HTTP',
    ADD COLUMN IF NOT EXISTS tcp_host VARCHAR(253),
    ADD COLUMN IF NOT EXISTS tcp_port INTEGER,
    ADD COLUMN IF NOT EXISTS dns_hostname VARCHAR(253),
    ADD COLUMN IF NOT EXISTS dns_record_type VARCHAR(10) NOT NULL DEFAULT 'A',
    ADD COLUMN IF NOT EXISTS dns_expected_values TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS method VARCHAR(10) NOT NULL DEFAULT 'GET',
    ADD COLUMN IF NOT EXISTS headers JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS body TEXT,
    ADD COLUMN IF NOT EXISTS timeout_ms INTEGER NOT NULL DEFAULT 10000,
    ADD COLUMN IF NOT EXISTS expected_status_codes JSONB,
    ADD COLUMN IF NOT EXISTS expected_keyword VARCHAR(500),
    ADD COLUMN IF NOT EXISTS max_response_time_ms INTEGER,
    ADD COLUMN IF NOT EXISTS heartbeat_grace_seconds INTEGER NOT NULL DEFAULT 60,
    ADD COLUMN IF NOT EXISTS slo_target_percent NUMERIC(5,2) NOT NULL DEFAULT 99.90,
    ADD COLUMN IF NOT EXISTS slo_window_days INTEGER NOT NULL DEFAULT 30;

DO $migration$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'monitors_slo_target_percent_check'
          AND conrelid = 'public.monitors'::regclass
    ) THEN
        ALTER TABLE public.monitors
            ADD CONSTRAINT monitors_slo_target_percent_check
            CHECK (slo_target_percent >= 90.00 AND slo_target_percent <= 100.00);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'monitors_slo_window_days_check'
          AND conrelid = 'public.monitors'::regclass
    ) THEN
        ALTER TABLE public.monitors
            ADD CONSTRAINT monitors_slo_window_days_check
            CHECK (slo_window_days BETWEEN 1 AND 365);
    END IF;
END
$migration$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'monitors_heartbeat_grace_seconds_check'
          AND conrelid = 'monitors'::regclass
    ) THEN
        ALTER TABLE monitors
            ADD CONSTRAINT monitors_heartbeat_grace_seconds_check
            CHECK (heartbeat_grace_seconds BETWEEN 0 AND 86400);
    END IF;
END $$;


ALTER TABLE monitors
    DROP CONSTRAINT IF EXISTS monitors_monitor_type_check;

ALTER TABLE monitors
    ADD CONSTRAINT monitors_monitor_type_check
    CHECK (monitor_type IN ('HTTP', 'TCP', 'DNS', 'HEARTBEAT'));

CREATE TABLE IF NOT EXISTS heartbeat_monitor_secrets (
    monitor_id INTEGER PRIMARY KEY
        REFERENCES monitors(id) ON DELETE CASCADE,
    token_hash CHAR(64) NOT NULL UNIQUE,
    last_seen_at TIMESTAMPTZ,
    CONSTRAINT heartbeat_token_hash_format
        CHECK (token_hash ~ '^[a-f0-9]{64}$')
);

CREATE INDEX IF NOT EXISTS idx_heartbeat_monitor_last_seen
    ON heartbeat_monitor_secrets (last_seen_at);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'monitors_tcp_port_check'
          AND conrelid = 'monitors'::regclass
    ) THEN
        ALTER TABLE monitors
            ADD CONSTRAINT monitors_tcp_port_check
            CHECK (tcp_port IS NULL OR tcp_port BETWEEN 1 AND 65535);
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'monitors_timeout_ms_check'
          AND conrelid = 'monitors'::regclass
    ) THEN
        ALTER TABLE monitors
            ADD CONSTRAINT monitors_timeout_ms_check
            CHECK (timeout_ms BETWEEN 1 AND 30000);
    END IF;
END $$;

CREATE OR REPLACE FUNCTION public.is_valid_http_status_codes(value JSONB)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
AS $function$
DECLARE
    item JSONB;
    code NUMERIC;
    seen_codes INTEGER[] := ARRAY[]::INTEGER[];
BEGIN
    IF value IS NULL THEN
        RETURN TRUE;
    END IF;

    IF jsonb_typeof(value) <> 'array' THEN
        RETURN FALSE;
    END IF;

    IF jsonb_array_length(value) NOT BETWEEN 1 AND 20 THEN
        RETURN FALSE;
    END IF;

    FOR item IN SELECT jsonb_array_elements(value)
    LOOP
        IF jsonb_typeof(item) <> 'number' THEN
            RETURN FALSE;
        END IF;

        code := (item #>> '{}')::NUMERIC;

        IF code <> trunc(code) OR code < 100 OR code > 599 THEN
            RETURN FALSE;
        END IF;

        IF code::INTEGER = ANY(seen_codes) THEN
            RETURN FALSE;
        END IF;

        seen_codes := array_append(seen_codes, code::INTEGER);
    END LOOP;

    RETURN TRUE;
END;
$function$;

ALTER TABLE monitors
    DROP CONSTRAINT IF EXISTS monitors_expected_status_codes_check;

ALTER TABLE monitors
    ADD CONSTRAINT monitors_expected_status_codes_check
    CHECK (public.is_valid_http_status_codes(expected_status_codes));

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'monitors_max_response_time_check'
          AND conrelid = 'monitors'::regclass
    ) THEN
        ALTER TABLE monitors
            ADD CONSTRAINT monitors_max_response_time_check
            CHECK (
                max_response_time_ms IS NULL
                OR max_response_time_ms BETWEEN 1 AND 30000
            );
    END IF;
END $$;

        `);


        await client.query(`
ALTER TABLE monitors
    ADD COLUMN IF NOT EXISTS next_check_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE monitors
    ADD COLUMN IF NOT EXISTS check_claim_token UUID,
    ADD COLUMN IF NOT EXISTS check_claimed_until TIMESTAMPTZ;

DO $migration$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'monitors_check_claim_pair'
          AND conrelid = 'public.monitors'::regclass
    ) THEN
        ALTER TABLE monitors
            ADD CONSTRAINT monitors_check_claim_pair
            CHECK (
                (check_claim_token IS NULL) =
                (check_claimed_until IS NULL)
            );
    END IF;
END
$migration$;

CREATE INDEX IF NOT EXISTS idx_monitors_due
    ON monitors (next_check_at, id)
    WHERE is_active = true;
        `);
        await client.query(`
CREATE TABLE IF NOT EXISTS status_pages (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    slug VARCHAR(64) NOT NULL UNIQUE,
    title VARCHAR(120) NOT NULL DEFAULT 'System Status',
    description VARCHAR(500) NOT NULL DEFAULT '',
    is_public BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS status_page_monitors (
    status_page_id INTEGER NOT NULL REFERENCES status_pages(id) ON DELETE CASCADE,
    monitor_id INTEGER NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
    PRIMARY KEY (status_page_id, monitor_id)
);

CREATE INDEX IF NOT EXISTS idx_status_page_monitors_monitor
    ON status_page_monitors (monitor_id);

CREATE TABLE IF NOT EXISTS status_page_incidents (
    id BIGSERIAL PRIMARY KEY,
    status_page_id INTEGER NOT NULL
        REFERENCES status_pages(id) ON DELETE CASCADE,
    title VARCHAR(160) NOT NULL,
    impact VARCHAR(10) NOT NULL
        CHECK (impact IN ('minor', 'major', 'critical')),
    status VARCHAR(20) NOT NULL DEFAULT 'investigating'
        CHECK (status IN ('investigating', 'identified', 'monitoring', 'resolved')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at TIMESTAMPTZ,
    CONSTRAINT status_page_incident_title_not_empty
        CHECK (length(trim(title)) > 0),
    CONSTRAINT status_page_incident_resolution_consistent
        CHECK (
            (status = 'resolved' AND resolved_at IS NOT NULL)
            OR
            (status <> 'resolved' AND resolved_at IS NULL)
        )
);

CREATE TABLE IF NOT EXISTS status_page_incident_updates (
    id BIGSERIAL PRIMARY KEY,
    incident_id BIGINT NOT NULL
        REFERENCES status_page_incidents(id) ON DELETE CASCADE,
    status VARCHAR(20) NOT NULL
        CHECK (status IN ('investigating', 'identified', 'monitoring', 'resolved')),
    message TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT status_page_incident_update_message_not_empty
        CHECK (length(trim(message)) > 0)
);

CREATE TABLE IF NOT EXISTS status_page_incident_monitors (
    incident_id BIGINT NOT NULL
        REFERENCES status_page_incidents(id) ON DELETE CASCADE,
    monitor_id INTEGER NOT NULL
        REFERENCES monitors(id) ON DELETE CASCADE,
    PRIMARY KEY (incident_id, monitor_id)
);

CREATE INDEX IF NOT EXISTS idx_status_page_incidents_page_updated
    ON status_page_incidents (status_page_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_status_page_incidents_status
    ON status_page_incidents (status_page_id, status);

CREATE INDEX IF NOT EXISTS idx_status_page_incident_updates_timeline
    ON status_page_incident_updates (incident_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_status_page_incident_monitors_monitor
    ON status_page_incident_monitors (monitor_id);

CREATE TABLE IF NOT EXISTS monitor_check_state (
    monitor_id INTEGER PRIMARY KEY
        REFERENCES monitors(id) ON DELETE CASCADE,
    confirmed_status VARCHAR(10)
        CHECK (confirmed_status IN ('UP', 'DOWN')),
    consecutive_failures INTEGER NOT NULL DEFAULT 0
        CHECK (consecutive_failures >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
        `);
        await client.query(`
CREATE TABLE IF NOT EXISTS api_tests (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    steps JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT api_tests_name_not_empty CHECK (length(trim(name)) > 0),
    CONSTRAINT api_tests_steps_array CHECK (
        jsonb_typeof(steps) = 'array'
        AND jsonb_array_length(steps) BETWEEN 1 AND 10
    ),
    CONSTRAINT api_tests_id_user_unique UNIQUE (id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_api_tests_user_updated
    ON api_tests (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS api_test_runs (
    id BIGSERIAL PRIMARY KEY,
    api_test_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    status VARCHAR(10) NOT NULL CHECK (status IN ('passed', 'failed')),
    results JSONB NOT NULL DEFAULT '[]'::jsonb,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ,
    duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
    CONSTRAINT api_test_runs_test_owner_fk
        FOREIGN KEY (api_test_id, user_id)
        REFERENCES api_tests(id, user_id) ON DELETE CASCADE,
    CONSTRAINT api_test_runs_results_array
        CHECK (jsonb_typeof(results) = 'array')
);

CREATE INDEX IF NOT EXISTS idx_api_test_runs_test_started
    ON api_test_runs (api_test_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_api_test_runs_user_started
    ON api_test_runs (user_id, started_at DESC);
        `);

        await client.query(`
ALTER TABLE notification_channels
    ADD COLUMN IF NOT EXISTS email TEXT;

ALTER TABLE notification_channels
    ALTER COLUMN url DROP NOT NULL;

ALTER TABLE notification_channels
    DROP CONSTRAINT IF EXISTS notification_channels_type_check;

ALTER TABLE notification_channels
    ADD CONSTRAINT notification_channels_type_check
    CHECK (type IN ('slack', 'webhook', 'email'));

ALTER TABLE notification_channels
    DROP CONSTRAINT IF EXISTS notification_channels_destination_check;

ALTER TABLE notification_channels
    ADD CONSTRAINT notification_channels_destination_check
    CHECK (
        (
            type IN ('slack', 'webhook')
            AND url IS NOT NULL
            AND length(trim(url)) > 0
            AND email IS NULL
        )
        OR
        (
            type = 'email'
            AND url IS NULL
            AND email IS NOT NULL
            AND length(trim(email)) > 0
        )
    );
        `);

                await client.query(`
            CREATE TABLE IF NOT EXISTS host_processes (
                host_id INTEGER PRIMARY KEY REFERENCES hosts(id) ON DELETE CASCADE,
                collected_at TIMESTAMPTZ NOT NULL,
                processes JSONB NOT NULL DEFAULT '[]'::jsonb,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
        `);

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
    } catch (error) {
        console.error('GLOBAL SETUP DATABASE ERROR:', error);
        throw error;
    } finally {
        await client.end();
    }
};



