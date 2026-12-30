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

        // Shared state for several backend instances.
        await client.query(require('fs').readFileSync(
            path.resolve(__dirname, '../../migrations/20270105_horizontal_scaling.sql'),
            'utf8'
        ));

        // Custom metrics table (migrations/20261123_custom_metrics.sql).
        await client.query(require('fs').readFileSync(
            path.resolve(__dirname, '../../migrations/20261123_custom_metrics.sql'),
            'utf8'
        ));

        // Preferences, webhook signing and change history.
        await client.query(require('fs').readFileSync(
            path.resolve(__dirname, '../../migrations/20261229_configuration_tier3.sql'),
            'utf8'
        ));

        // Account sessions and channel verification.
        await client.query(require('fs').readFileSync(
            path.resolve(__dirname, '../../migrations/20261228_configuration_tier2.sql'),
            'utf8'
        ));

        // Log search indexes and alert rules.
        await client.query(require('fs').readFileSync(
            path.resolve(__dirname, '../../migrations/20261227_logs_search_alerts.sql'),
            'utf8'
        ));

        await client.query(`
            ALTER TABLE job_runs
                ADD COLUMN IF NOT EXISTS last_result JSONB;
        `);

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

        // API test secret variables and run retention (migrations/20261213_api_test_secrets_and_history.sql)
        await client.query(`
ALTER TABLE api_tests
    ADD COLUMN IF NOT EXISTS secrets JSONB NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'api_tests_secrets_object'
    ) THEN
        ALTER TABLE api_tests
            ADD CONSTRAINT api_tests_secrets_object
            CHECK (jsonb_typeof(secrets) = 'object');
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_api_test_runs_started
    ON api_test_runs (started_at);
        `);

        // API test scheduling and statistics (same file production uses)
        await client.query(require('fs').readFileSync(
            path.join(__dirname, '../../migrations/20261214_api_test_scheduling.sql'),
            'utf8'
        ));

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

        // Real process totals and report interval (migrations/20261206_host_process_totals.sql)
        await client.query(`
            ALTER TABLE host_processes
                ADD COLUMN IF NOT EXISTS total_count INTEGER CHECK (total_count >= 0),
                ADD COLUMN IF NOT EXISTS state_counts JSONB,
                ADD COLUMN IF NOT EXISTS interval_ms INTEGER CHECK (interval_ms > 0)
        `);

                await client.query(`
            CREATE TABLE IF NOT EXISTS host_process_samples (
                host_id INTEGER NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
                collected_at TIMESTAMPTZ NOT NULL,
                pid BIGINT NOT NULL CHECK (pid >= 0),
                name VARCHAR(255) NOT NULL,
                cpu DOUBLE PRECISION NOT NULL CHECK (
                    cpu >= 0 AND cpu < 'Infinity'::DOUBLE PRECISION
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
        `);

        await client.query(`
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
        `);
        await client.query(`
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
                CONSTRAINT host_process_events_event_unique
                    UNIQUE (host_id, event_id)
            );

            CREATE INDEX IF NOT EXISTS idx_host_process_events_host_time
                ON host_process_events (host_id, occurred_at DESC);

            CREATE INDEX IF NOT EXISTS idx_host_process_events_host_pid_time
                ON host_process_events (host_id, pid, occurred_at DESC);
        `);
// Name groups and core count (migrations/20261207_host_process_depth.sql)
        await client.query(`
            ALTER TABLE host_processes
                ADD COLUMN IF NOT EXISTS groups JSONB,
                ADD COLUMN IF NOT EXISTS cpu_cores INTEGER CHECK (cpu_cores > 0)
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
    } catch (error) {
        console.error('GLOBAL SETUP DATABASE ERROR:', error);
        throw error;
    } finally {
        await client.end();
    }
};
