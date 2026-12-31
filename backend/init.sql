-- This file assumes UTC, also when run with psql.
SET TIME ZONE 'UTC';

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) UNIQUE NOT NULL,
  password VARCHAR(255) NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS metrics (
  id SERIAL PRIMARY KEY,
  cpu_usage FLOAT,
  memory_usage FLOAT,
  disk_usage FLOAT,
  network_in FLOAT,
  network_out FLOAT,
  timestamp TIMESTAMPTZ DEFAULT NOW()
);

-- Hosts must exist before tables that reference hosts(id).
CREATE TABLE IF NOT EXISTS hosts (
  id SERIAL PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  api_key_hash VARCHAR(64) NOT NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_hosts_user ON hosts (user_id);

-- Each user can register a host name only once.
CREATE UNIQUE INDEX IF NOT EXISTS idx_hosts_user_name
  ON hosts (user_id, name);

-- Custom host metrics with dimensions and tags.
CREATE TABLE IF NOT EXISTS custom_metrics (
  id BIGSERIAL PRIMARY KEY,
  host_id INTEGER NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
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

-- Generic metric storage: observations and rollups for tagged metrics.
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

-- Remove the obsolete duplicate index.
DROP INDEX IF EXISTS idx_hosts_user_name_unique;

-- Alerts associated with individual hosts.
CREATE TABLE IF NOT EXISTS alerts (
  id SERIAL PRIMARY KEY,
  metric_name VARCHAR(50),
  metric_value FLOAT,
  average_value FLOAT,
  severity VARCHAR(20) NOT NULL DEFAULT 'Warning',
  host_id INTEGER REFERENCES hosts(id) ON DELETE CASCADE,
  timestamp TIMESTAMPTZ DEFAULT NOW(),
  acknowledged_at TIMESTAMPTZ,
  acknowledged_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_alerts_host_timestamp
  ON alerts (host_id, timestamp DESC);

CREATE TABLE IF NOT EXISTS alert_rules (
  id SERIAL PRIMARY KEY,
  metric_name VARCHAR(50) NOT NULL,
  operator VARCHAR(5) NOT NULL,
  threshold FLOAT NOT NULL,
  duration INTEGER DEFAULT 1,
  is_active BOOLEAN DEFAULT true,
  is_default BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT NOW()
);


-- Persist alert evaluation state across backend restarts.
CREATE TABLE IF NOT EXISTS alert_rule_states (
    host_id INTEGER NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
    rule_id INTEGER NOT NULL REFERENCES alert_rules(id) ON DELETE CASCADE,
    consecutive_breaches INTEGER NOT NULL DEFAULT 0,
    is_breaching BOOLEAN NOT NULL DEFAULT false,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (host_id, rule_id)
);


CREATE TABLE IF NOT EXISTS monitors (
  id SERIAL PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  url VARCHAR(500) NOT NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  is_active BOOLEAN DEFAULT true,
  slo_target_percent NUMERIC(5,2) NOT NULL DEFAULT 99.90 CHECK (slo_target_percent >= 90.00 AND slo_target_percent <= 100.00),
  slo_window_days INTEGER NOT NULL DEFAULT 30 CHECK (slo_window_days BETWEEN 1 AND 365),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_monitors_user ON monitors (user_id);


CREATE TABLE IF NOT EXISTS monitor_results (
  id SERIAL PRIMARY KEY,
  monitor_id INTEGER REFERENCES monitors(id) ON DELETE CASCADE,
  status VARCHAR(10) NOT NULL,
  response_time_ms INTEGER,
  status_code INTEGER,
  error_type VARCHAR(50),
  error_message TEXT,
dns_time_ms DOUBLE PRECISION,
connect_time_ms DOUBLE PRECISION,
tls_time_ms DOUBLE PRECISION,
certificate_expires_at TIMESTAMPTZ,
certificate_days_remaining INTEGER,
ttfb_time_ms DOUBLE PRECISION,
download_time_ms DOUBLE PRECISION,
checked_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_monitor_results_monitor_checked
  ON monitor_results (monitor_id, checked_at DESC);

CREATE TABLE IF NOT EXISTS logs (
  id SERIAL PRIMARY KEY,
  level VARCHAR(10) NOT NULL,
  service VARCHAR(100),
  source VARCHAR(100),
  method VARCHAR(10),
  endpoint VARCHAR(255),
  status_code INTEGER,
  response_time_ms INTEGER,
  ip_address VARCHAR(50),
  message TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_logs_created_at
  ON logs (created_at DESC);

CREATE TABLE IF NOT EXISTS monitor_events (
  id SERIAL PRIMARY KEY,
  monitor_id INTEGER REFERENCES monitors(id) ON DELETE CASCADE,
  type VARCHAR(10) NOT NULL,
  message TEXT,
  response_time_ms INTEGER,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  acknowledged_at TIMESTAMPTZ,
  acknowledged_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_monitor_events_monitor_created
  ON monitor_events (monitor_id, created_at DESC);

ALTER TABLE metrics
  ADD COLUMN IF NOT EXISTS host_id INTEGER
  REFERENCES hosts(id) ON DELETE CASCADE;

ALTER TABLE metrics
  ADD COLUMN IF NOT EXISTS sample_id UUID,
  ADD COLUMN IF NOT EXISTS collected_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS idx_metrics_host_sample_id_unique
  ON metrics (host_id, sample_id);

CREATE INDEX IF NOT EXISTS idx_metrics_host_collected_at
  ON metrics (host_id, (COALESCE(collected_at, timestamp)) DESC);

CREATE INDEX IF NOT EXISTS idx_metrics_host_timestamp
  ON metrics (host_id, timestamp DESC);

CREATE TABLE IF NOT EXISTS metric_rollups_5m (
  id SERIAL PRIMARY KEY,
  host_id INTEGER REFERENCES hosts(id) ON DELETE CASCADE,
  bucket_start TIMESTAMPTZ NOT NULL,
  cpu_usage_avg FLOAT,
  cpu_usage_min FLOAT,
  cpu_usage_max FLOAT,
  memory_usage_avg FLOAT,
  memory_usage_min FLOAT,
  memory_usage_max FLOAT,
  disk_usage_avg FLOAT,
  disk_usage_min FLOAT,
  disk_usage_max FLOAT,
  network_in_avg FLOAT,
  network_in_min FLOAT,
  network_in_max FLOAT,
  network_out_avg FLOAT,
  network_out_min FLOAT,
  network_out_max FLOAT,
  sample_count INTEGER,
  minute_mask INTEGER CHECK (minute_mask BETWEEN 0 AND 31),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (host_id, bucket_start)
);

CREATE INDEX IF NOT EXISTS idx_rollup5m_host_bucket
  ON metric_rollups_5m (host_id, bucket_start DESC);

CREATE TABLE IF NOT EXISTS metric_rollups_1h (
  id SERIAL PRIMARY KEY,
  host_id INTEGER REFERENCES hosts(id) ON DELETE CASCADE,
  bucket_start TIMESTAMPTZ NOT NULL,
  cpu_usage_avg FLOAT,
  cpu_usage_min FLOAT,
  cpu_usage_max FLOAT,
  memory_usage_avg FLOAT,
  memory_usage_min FLOAT,
  memory_usage_max FLOAT,
  disk_usage_avg FLOAT,
  disk_usage_min FLOAT,
  disk_usage_max FLOAT,
  network_in_avg FLOAT,
  network_in_min FLOAT,
  network_in_max FLOAT,
  network_out_avg FLOAT,
  network_out_min FLOAT,
  network_out_max FLOAT,
  sample_count INTEGER,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (host_id, bucket_start)
);

CREATE INDEX IF NOT EXISTS idx_rollup1h_host_bucket
  ON metric_rollups_1h (host_id, bucket_start DESC);

ALTER TABLE hosts
  ADD COLUMN IF NOT EXISTS user_id INTEGER
  REFERENCES users(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_hosts_user ON hosts (user_id);

ALTER TABLE alerts
  ADD COLUMN IF NOT EXISTS host_id INTEGER
  REFERENCES hosts(id) ON DELETE CASCADE;

ALTER TABLE alerts
  ADD COLUMN IF NOT EXISTS severity VARCHAR(20) NOT NULL DEFAULT 'Warning';

CREATE INDEX IF NOT EXISTS idx_alerts_host_timestamp
  ON alerts (host_id, timestamp DESC);

ALTER TABLE monitors
  ADD COLUMN IF NOT EXISTS user_id INTEGER
  REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE monitors
  ADD COLUMN IF NOT EXISTS interval_seconds INTEGER NOT NULL DEFAULT 30;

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

-- Configurable HTTP request settings.
-- Defaults preserve existing monitor behaviour.
ALTER TABLE monitors
  ADD COLUMN IF NOT EXISTS method VARCHAR(10) NOT NULL DEFAULT 'GET',
  ADD COLUMN IF NOT EXISTS headers JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS body TEXT,
  ADD COLUMN IF NOT EXISTS timeout_ms INTEGER NOT NULL DEFAULT 10000;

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

-- HTTP, TCP, and DNS monitor support.
-- Existing monitors remain HTTP.
ALTER TABLE monitors
  ADD COLUMN IF NOT EXISTS monitor_type VARCHAR(10) NOT NULL DEFAULT 'HTTP';

ALTER TABLE monitors
  ADD COLUMN IF NOT EXISTS tcp_host VARCHAR(253);

ALTER TABLE monitors
  ADD COLUMN IF NOT EXISTS tcp_port INTEGER;

ALTER TABLE monitors
  ADD COLUMN IF NOT EXISTS dns_hostname VARCHAR(253);

ALTER TABLE monitors
  ADD COLUMN IF NOT EXISTS dns_record_type VARCHAR(10) NOT NULL DEFAULT 'A';

ALTER TABLE monitors
  ADD COLUMN IF NOT EXISTS dns_expected_values TEXT[] NOT NULL DEFAULT '{}';

-- Replace the existing constraint so DNS monitors are permitted.
ALTER TABLE monitors
  DROP CONSTRAINT IF EXISTS monitors_monitor_type_check;

ALTER TABLE monitors
  ADD CONSTRAINT monitors_monitor_type_check
  CHECK (monitor_type IN ('HTTP', 'TCP', 'DNS', 'HEARTBEAT'));

-- Configurable additional grace period for heartbeat monitors.
ALTER TABLE monitors
  ADD COLUMN IF NOT EXISTS heartbeat_grace_seconds INTEGER NOT NULL DEFAULT 60;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'monitors_heartbeat_grace_seconds_check'
      AND conrelid = 'monitors'::regclass
  ) THEN
    ALTER TABLE monitors
      ADD CONSTRAINT monitors_heartbeat_grace_seconds_check
      CHECK (heartbeat_grace_seconds BETWEEN 0 AND 86400);
  END IF;
END $$;
-- Heartbeat monitors: store only token hashes, never raw check-in tokens.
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

CREATE INDEX IF NOT EXISTS idx_monitors_user ON monitors (user_id);

ALTER TABLE alert_rules
  ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE alert_rules
  ADD COLUMN IF NOT EXISTS user_id INTEGER
  REFERENCES users(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_alert_rules_user ON alert_rules (user_id);

ALTER TABLE alert_rules
  ADD COLUMN IF NOT EXISTS host_id INTEGER
  REFERENCES hosts(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_alert_rules_host_scope
  ON alert_rules (user_id, host_id, is_active);

-- Clear a rule's breach state when it is switched on or off, moved to another
-- host, or pointed at another metric (see migrations/20261124_alert_rule_state_reset.sql).
CREATE OR REPLACE FUNCTION reset_alert_rule_state() RETURNS trigger AS $$
BEGIN
  DELETE FROM alert_rule_states WHERE rule_id = NEW.id;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_alert_rule_state_reset ON alert_rules;

CREATE TRIGGER trg_alert_rule_state_reset
AFTER UPDATE OF is_active, host_id, metric_name ON alert_rules
FOR EACH ROW
WHEN (
  OLD.is_active IS DISTINCT FROM NEW.is_active
  OR OLD.host_id IS DISTINCT FROM NEW.host_id
  OR OLD.metric_name IS DISTINCT FROM NEW.metric_name
)
EXECUTE PROCEDURE reset_alert_rule_state();

ALTER TABLE hosts
  ADD COLUMN IF NOT EXISTS tags TEXT[] DEFAULT '{}';

CREATE INDEX IF NOT EXISTS idx_hosts_tags
  ON hosts USING GIN (tags);

CREATE TABLE IF NOT EXISTS traces (
  id SERIAL PRIMARY KEY,
  host_id INTEGER REFERENCES hosts(id) ON DELETE CASCADE,
  method VARCHAR(10) NOT NULL,
  route VARCHAR(255) NOT NULL,
  status_code INTEGER,
  duration_ms INTEGER,
  timestamp TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_traces_host_timestamp
  ON traces (host_id, timestamp DESC);

ALTER TABLE traces
  ADD COLUMN IF NOT EXISTS service_name VARCHAR(100),
  ADD COLUMN IF NOT EXISTS environment VARCHAR(50),
  ADD COLUMN IF NOT EXISTS service_version VARCHAR(50);

CREATE OR REPLACE FUNCTION set_trace_service_name() RETURNS trigger AS $$
BEGIN
  IF NEW.service_name IS NULL OR btrim(NEW.service_name) = '' THEN
    SELECT left(h.name, 100) INTO NEW.service_name
    FROM hosts h
    WHERE h.id = NEW.host_id;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_traces_service_name ON traces;

CREATE TRIGGER trg_traces_service_name
BEFORE INSERT ON traces
FOR EACH ROW
EXECUTE PROCEDURE set_trace_service_name();

UPDATE traces t
SET service_name = left(h.name, 100)
FROM hosts h
WHERE h.id = t.host_id
  AND (t.service_name IS NULL OR btrim(t.service_name) = '');

CREATE INDEX IF NOT EXISTS idx_traces_host_service_timestamp
  ON traces (host_id, service_name, timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_traces_host_route_timestamp
  ON traces (host_id, route, timestamp DESC);

CREATE TABLE IF NOT EXISTS apm_rollups (
  id BIGSERIAL PRIMARY KEY,
  host_id INTEGER NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
  bucket_start TIMESTAMPTZ NOT NULL,
  method VARCHAR(10) NOT NULL,
  route VARCHAR(255) NOT NULL,
  service_name VARCHAR(100),
  environment VARCHAR(50),
  service_version VARCHAR(50),
  request_count BIGINT NOT NULL DEFAULT 0,
  duration_count BIGINT NOT NULL DEFAULT 0,
  duration_sum_ms BIGINT NOT NULL DEFAULT 0,
  max_duration_ms INTEGER,
  error_count BIGINT NOT NULL DEFAULT 0,
  client_error_count BIGINT NOT NULL DEFAULT 0,
  status_code_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
  latency_histogram JSONB NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT apm_rollups_histogram_object
    CHECK (jsonb_typeof(latency_histogram) = 'object'),
  CONSTRAINT uq_apm_rollups_bucket UNIQUE NULLS NOT DISTINCT (host_id, bucket_start, method, route, service_name)
);

CREATE INDEX IF NOT EXISTS idx_apm_rollups_host_bucket
  ON apm_rollups (host_id, bucket_start DESC);

CREATE INDEX IF NOT EXISTS idx_apm_rollups_host_route_bucket
  ON apm_rollups (host_id, route, bucket_start DESC);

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

CREATE TABLE IF NOT EXISTS metric_baselines (
  id SERIAL PRIMARY KEY,
  host_id INTEGER REFERENCES hosts(id) ON DELETE CASCADE,
  metric_name VARCHAR(50) NOT NULL,
  mean FLOAT NOT NULL,
  stddev FLOAT NOT NULL,
  sample_count INTEGER NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (host_id, metric_name)
);

CREATE TABLE IF NOT EXISTS anomalies (
  id SERIAL PRIMARY KEY,
  host_id INTEGER REFERENCES hosts(id) ON DELETE CASCADE,
  metric_name VARCHAR(50) NOT NULL,
  value FLOAT NOT NULL,
  baseline_mean FLOAT NOT NULL,
  baseline_stddev FLOAT NOT NULL,
  deviation_score FLOAT NOT NULL,
  bucket_start TIMESTAMPTZ,
  timestamp TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_anomalies_host_timestamp
  ON anomalies (host_id, timestamp DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_anomalies_host_metric_bucket
  ON anomalies (host_id, metric_name, bucket_start)
  WHERE bucket_start IS NOT NULL;

CREATE TABLE IF NOT EXISTS anomaly_detection_buckets (
  host_id INTEGER NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
  metric_name VARCHAR(50) NOT NULL,
  bucket_start TIMESTAMPTZ NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (host_id, metric_name, bucket_start)
);

CREATE INDEX IF NOT EXISTS idx_anomaly_detection_buckets_processed
  ON anomaly_detection_buckets (processed_at);

ALTER TABLE monitors
  ADD COLUMN IF NOT EXISTS tags TEXT[] DEFAULT '{}';

CREATE INDEX IF NOT EXISTS idx_monitors_tags
  ON monitors USING GIN (tags);

CREATE TABLE IF NOT EXISTS dashboards (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  layout JSONB NOT NULL DEFAULT '[]',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_dashboards_user_id
  ON dashboards (user_id);

ALTER TABLE logs
  ADD COLUMN IF NOT EXISTS user_id INTEGER
  REFERENCES users(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_logs_user_created_id
  ON logs (user_id, created_at DESC, id DESC);
-- Covered by the index above.
DROP INDEX IF EXISTS idx_logs_user_id;

-- Logs sent by agents and applications.
ALTER TABLE logs
    ADD COLUMN IF NOT EXISTS host_id INTEGER REFERENCES hosts(id) ON DELETE CASCADE,
    ADD COLUMN IF NOT EXISTS event_id UUID,
    -- When the server stored the row. created_at is when the event happened.
    ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ DEFAULT NOW(),
    ADD COLUMN IF NOT EXISTS attributes JSONB,
    ADD COLUMN IF NOT EXISTS trace_id VARCHAR(32);

-- Makes a retried batch harmless. Rows without an event_id never conflict.
CREATE UNIQUE INDEX IF NOT EXISTS idx_logs_host_event
    ON logs (host_id, event_id);

DO $logs_level$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'logs_level_check' AND conrelid = 'public.logs'::regclass
    ) THEN
        ALTER TABLE logs
            ADD CONSTRAINT logs_level_check
            CHECK (level IN ('DEBUG', 'INFO', 'WARN', 'ERROR')) NOT VALID;
    END IF;
END $logs_level$;

-- Host metadata reported by the agent.
ALTER TABLE hosts ADD COLUMN IF NOT EXISTS hostname VARCHAR(255);
ALTER TABLE hosts ADD COLUMN IF NOT EXISTS os VARCHAR(255);
ALTER TABLE hosts ADD COLUMN IF NOT EXISTS platform VARCHAR(50);
ALTER TABLE hosts ADD COLUMN IF NOT EXISTS arch VARCHAR(50);
ALTER TABLE hosts ADD COLUMN IF NOT EXISTS cpu_model VARCHAR(255);
ALTER TABLE hosts ADD COLUMN IF NOT EXISTS cpu_cores INTEGER;
ALTER TABLE hosts ADD COLUMN IF NOT EXISTS total_memory_mb INTEGER;
ALTER TABLE hosts ADD COLUMN IF NOT EXISTS ip_address VARCHAR(64);
ALTER TABLE hosts ADD COLUMN IF NOT EXISTS agent_version VARCHAR(50);
ALTER TABLE hosts ADD COLUMN IF NOT EXISTS boot_time TIMESTAMPTZ;

-- API keys are stored only as SHA-256 hashes. On an existing database the
-- plaintext keys are hashed in place, then the plaintext column is dropped.
ALTER TABLE hosts ADD COLUMN IF NOT EXISTS api_key_hash VARCHAR(64);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'hosts'
      AND column_name = 'api_key'
  ) THEN
    UPDATE hosts
    SET api_key_hash = encode(sha256(convert_to(api_key, 'UTF8')), 'hex')
    WHERE api_key_hash IS NULL;

    ALTER TABLE hosts DROP COLUMN api_key;
  END IF;
END $$;

ALTER TABLE hosts ALTER COLUMN api_key_hash SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_hosts_api_key_hash ON hosts (api_key_hash);


CREATE TABLE IF NOT EXISTS monitor_certificate_alert_state (
    monitor_id INTEGER PRIMARY KEY
        REFERENCES monitors(id) ON DELETE CASCADE,
    certificate_expires_at TIMESTAMPTZ,
    last_alert_level SMALLINT NOT NULL DEFAULT 0
        CHECK (last_alert_level BETWEEN 0 AND 4),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Outbound notification channels (Slack / generic webhook / email), per user.
CREATE TABLE IF NOT EXISTS notification_channels (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type VARCHAR(20) NOT NULL CHECK (type IN ('slack', 'webhook', 'email')),
  name VARCHAR(100) NOT NULL,
  url TEXT,
  email TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  CONSTRAINT notification_channels_destination_check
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
    )
);

CREATE INDEX IF NOT EXISTS idx_notification_channels_user
  ON notification_channels (user_id);

CREATE TABLE IF NOT EXISTS monitor_notification_settings (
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

  -- Per-monitor notification state (dedup + flap detection).
CREATE TABLE IF NOT EXISTS monitor_alert_state (
  monitor_id INTEGER PRIMARY KEY REFERENCES monitors(id) ON DELETE CASCADE,
  notified_status VARCHAR(10),
  last_notified_at TIMESTAMPTZ,
  is_flapping BOOLEAN NOT NULL DEFAULT false,
  flapping_since TIMESTAMPTZ,
  outage_started_at TIMESTAMPTZ,
  escalation_stage SMALLINT NOT NULL DEFAULT 0
    CHECK (escalation_stage BETWEEN 0 AND 5),
  escalation_paused_at TIMESTAMPTZ,
  escalation_paused_seconds INTEGER NOT NULL DEFAULT 0
    CHECK (escalation_paused_seconds >= 0),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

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

-- Re-notify interval for monitors that stay down (0 = disabled).
ALTER TABLE monitors
  ADD COLUMN IF NOT EXISTS renotify_minutes INTEGER NOT NULL DEFAULT 60;

-- Consecutive failed checks required before a monitor counts as DOWN.
-- Existing monitors stay at 1 (current behaviour); new monitors created
-- through the API default to 3.
ALTER TABLE monitors
  ADD COLUMN IF NOT EXISTS failure_threshold INTEGER NOT NULL DEFAULT 1;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'monitors_failure_threshold_check'
      AND conrelid = 'monitors'::regclass
  ) THEN
    ALTER TABLE monitors
      ADD CONSTRAINT monitors_failure_threshold_check
      CHECK (failure_threshold BETWEEN 1 AND 10);
  END IF;
END $$;


-- Optional HTTP response expectations. NULL preserves legacy HTTP behaviour.
ALTER TABLE monitors
  ADD COLUMN IF NOT EXISTS expected_status_codes JSONB,
  ADD COLUMN IF NOT EXISTS expected_keyword VARCHAR(500),
  ADD COLUMN IF NOT EXISTS max_response_time_ms INTEGER;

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
-- Confirmed uptime state and consecutive failures for each monitor.
-- A NULL confirmed_status is initialized from existing monitor history
-- when the monitor is checked for the first time after this migration.
CREATE TABLE IF NOT EXISTS monitor_check_state (
  monitor_id INTEGER PRIMARY KEY
    REFERENCES monitors(id) ON DELETE CASCADE,
  confirmed_status VARCHAR(10)
    CHECK (confirmed_status IN ('UP', 'DOWN')),
  consecutive_failures INTEGER NOT NULL DEFAULT 0
    CHECK (consecutive_failures >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Planned maintenance / muting. monitor_id NULL = all of the user's monitors.
CREATE TABLE IF NOT EXISTS maintenance_windows (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  monitor_id INTEGER REFERENCES monitors(id) ON DELETE CASCADE,
  reason VARCHAR(200),
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  CHECK (ends_at > starts_at)
);

CREATE INDEX IF NOT EXISTS idx_maintenance_windows_user
  ON maintenance_windows (user_id, starts_at, ends_at);

CREATE INDEX IF NOT EXISTS idx_maintenance_windows_monitor
  ON maintenance_windows (monitor_id);

-- Maintenance history: who ended a window early, and when it was due to end.
ALTER TABLE maintenance_windows
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS ended_early_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS scheduled_ends_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS ended_by INTEGER REFERENCES users(id) ON DELETE SET NULL;

-- Results recorded during a maintenance window are flagged, not deleted.
ALTER TABLE monitor_results
  ADD COLUMN IF NOT EXISTS in_maintenance BOOLEAN NOT NULL DEFAULT false;

-- Ensure existing databases have all monitor result fields.
ALTER TABLE monitor_results
  ADD COLUMN IF NOT EXISTS error_type VARCHAR(50),
  ADD COLUMN IF NOT EXISTS error_message TEXT,
  ADD COLUMN IF NOT EXISTS dns_time_ms DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS connect_time_ms DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS tls_time_ms DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS ttfb_time_ms DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS download_time_ms DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS certificate_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS certificate_days_remaining INTEGER;

-- ===== F1: monitor_results retention + hourly rollups =====
CREATE TABLE IF NOT EXISTS monitor_rollups_1h (
  monitor_id INTEGER NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  bucket_start TIMESTAMPTZ NOT NULL,
  total_checks INTEGER NOT NULL,        -- non-maintenance checks only
  up_checks INTEGER NOT NULL,           -- non-maintenance UP checks
  maintenance_checks INTEGER NOT NULL DEFAULT 0,
  avg_response_ms DOUBLE PRECISION,
  min_response_ms INTEGER,
  max_response_ms INTEGER,
  p95_response_ms DOUBLE PRECISION,
  PRIMARY KEY (monitor_id, bucket_start)
);

CREATE INDEX IF NOT EXISTS idx_monitor_rollups_1h_bucket
  ON monitor_rollups_1h (bucket_start);

-- Lets the retention DELETE find old rows without a full table scan.
CREATE INDEX IF NOT EXISTS idx_monitor_results_checked_at
  ON monitor_results (checked_at);

-- ===== F3: TIMESTAMP -> TIMESTAMPTZ =====
-- Pin the database default to UTC so date_trunc/bucketing is deterministic.
DO $$
BEGIN
  EXECUTE format('ALTER DATABASE %I SET timezone TO ''UTC''', current_database());
END $$;

-- Convert every remaining TIMESTAMP column. Idempotent: once converted, the
-- loop finds nothing. Aborts untouched unless this session is on UTC,
-- because stored naive values are assumed to be UTC.
DO $$
DECLARE
  r RECORD;
  converted INTEGER := 0;
BEGIN
  IF current_setting('TimeZone') NOT IN ('UTC', 'Etc/UTC') THEN
    RAISE EXCEPTION
      'F3 aborted: session TimeZone is %, expected UTC. Re-run init.sql in a new session.',
      current_setting('TimeZone');
  END IF;

  FOR r IN
    SELECT c.table_name, c.column_name
    FROM information_schema.columns c
    JOIN information_schema.tables t
      ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = 'public'
      AND t.table_type = 'BASE TABLE'
      AND c.data_type = 'timestamp without time zone'
    ORDER BY c.table_name, c.ordinal_position
  LOOP
    EXECUTE format(
      'ALTER TABLE %I ALTER COLUMN %I TYPE TIMESTAMPTZ USING %I AT TIME ZONE ''UTC''',
      r.table_name, r.column_name, r.column_name
    );
    converted := converted + 1;
  END LOOP;

  RAISE NOTICE 'F3: converted % timestamp column(s) to TIMESTAMPTZ', converted;
END $$;

-- ===== G1.1: multi-location checks =====

-- Agents (hosts) that also run a monitor, in addition to the central server.
CREATE TABLE IF NOT EXISTS monitor_locations (
  monitor_id INTEGER NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  host_id INTEGER NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (monitor_id, host_id)
);

CREATE INDEX IF NOT EXISTS idx_monitor_locations_host
  ON monitor_locations (host_id);

-- Raw probe results reported by agents. The quorum verdict is still written
-- to monitor_results as a single consolidated row, so uptime, history and
-- rollups never double-count.
CREATE TABLE IF NOT EXISTS monitor_location_results (
  id BIGSERIAL PRIMARY KEY,
  monitor_id INTEGER NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  host_id INTEGER NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
  status VARCHAR(10) NOT NULL CHECK (status IN ('UP', 'DOWN')),
  response_time_ms INTEGER,
  status_code INTEGER,
  error_type VARCHAR(50),
  error_message TEXT,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Latest result per (monitor, agent), used by quorum evaluation.
CREATE INDEX IF NOT EXISTS idx_monitor_location_results_latest
  ON monitor_location_results (monitor_id, host_id, checked_at DESC);

-- Used by retention cleanup.
CREATE INDEX IF NOT EXISTS idx_monitor_location_results_checked_at
  ON monitor_location_results (checked_at);

-- How many locations must report DOWN before the monitor counts as DOWN.
ALTER TABLE monitors
  ADD COLUMN IF NOT EXISTS quorum INTEGER NOT NULL DEFAULT 1 CHECK (quorum >= 1);

-- ===== G3: multi-step API tests =====
CREATE TABLE IF NOT EXISTS api_tests (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL
        REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    steps JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT api_tests_name_not_empty
        CHECK (length(trim(name)) > 0),

    CONSTRAINT api_tests_steps_array
        CHECK (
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
    status VARCHAR(10) NOT NULL
        CHECK (status IN ('passed', 'failed')),
    results JSONB NOT NULL DEFAULT '[]'::jsonb,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ,
    duration_ms INTEGER
        CHECK (duration_ms IS NULL OR duration_ms >= 0),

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

-- Secret variables (encrypted) and run retention (migrations/20261213_api_test_secrets_and_history.sql)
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

-- (migrations/20261214_api_test_scheduling.sql)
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


-- ===== Public status pages =====
-- Previously only in migrations/20261027_public_status_pages.sql, so a fresh
-- install from init.sql had no status page tables.
CREATE TABLE IF NOT EXISTS status_pages (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL UNIQUE
        REFERENCES users(id) ON DELETE CASCADE,
    slug VARCHAR(64) NOT NULL UNIQUE,
    title VARCHAR(120) NOT NULL DEFAULT 'System Status',
    description VARCHAR(500) NOT NULL DEFAULT '',
    is_public BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS status_page_monitors (
    status_page_id INTEGER NOT NULL
        REFERENCES status_pages(id) ON DELETE CASCADE,
    monitor_id INTEGER NOT NULL
        REFERENCES monitors(id) ON DELETE CASCADE,
    PRIMARY KEY (status_page_id, monitor_id)
);

CREATE INDEX IF NOT EXISTS idx_status_page_monitors_monitor
    ON status_page_monitors (monitor_id);

-- Public names, groups and ordering (20261230_status_page_tier2.sql).
ALTER TABLE status_page_monitors
    ADD COLUMN IF NOT EXISTS display_name VARCHAR(80),
    ADD COLUMN IF NOT EXISTS group_name VARCHAR(60),
    ADD COLUMN IF NOT EXISTS position INTEGER NOT NULL DEFAULT 0;



-- ===== Status page incidents =====
-- Previously only in migrations/20261031_status_page_incidents.sql, so a fresh
-- install from init.sql had no incident tables and incident requests failed.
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

-- ===== Status page Tier 3 (20261231_status_page_tier3.sql) =====
ALTER TABLE status_pages
    ADD COLUMN IF NOT EXISTS logo_url VARCHAR(500),
    ADD COLUMN IF NOT EXISTS accent_color VARCHAR(7),
    ADD COLUMN IF NOT EXISTS support_url VARCHAR(500),
    ADD COLUMN IF NOT EXISTS show_response_times BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS allow_subscribers BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS status_page_subscribers (
    id BIGSERIAL PRIMARY KEY,
    status_page_id INTEGER NOT NULL
        REFERENCES status_pages(id) ON DELETE CASCADE,
    email VARCHAR(254) NOT NULL,
    confirmed_at TIMESTAMPTZ,
    confirmation_sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (status_page_id, email)
);

-- Emails waiting to be sent. Rows are removed once sent or given up on.
CREATE TABLE IF NOT EXISTS status_page_email_outbox (
    id BIGSERIAL PRIMARY KEY,
    subscriber_id BIGINT NOT NULL
        REFERENCES status_page_subscribers(id) ON DELETE CASCADE,
    subject VARCHAR(300) NOT NULL,
    body TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_status_page_email_outbox_due
    ON status_page_email_outbox (next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_status_page_email_outbox_subscriber
    ON status_page_email_outbox (subscriber_id);


-- ===== Per-monitor SLO target =====
-- The column was only inside CREATE TABLE monitors, so databases created
-- before it existed never received it and monitor creation failed with
-- 'column "slo_target_percent" of relation "monitors" does not exist'.
ALTER TABLE monitors
  ADD COLUMN IF NOT EXISTS slo_target_percent NUMERIC(5,2) NOT NULL DEFAULT 99.90
  CHECK (slo_target_percent >= 90.00 AND slo_target_percent <= 100.00);



-- ===== Background job health =====
-- Last success/failure of each metric rollup and cleanup job, so the health
-- endpoint does not report every job as "never succeeded" after a restart.
CREATE TABLE IF NOT EXISTS job_runs (
    job_name TEXT PRIMARY KEY,
    last_success_at TIMESTAMPTZ,
    last_failure_at TIMESTAMPTZ,
    last_error TEXT,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    last_result JSONB
);
CREATE TABLE IF NOT EXISTS metric_rollup_alert_state (
    job_name TEXT PRIMARY KEY,
    is_stale BOOLEAN NOT NULL DEFAULT FALSE,
    pending_event JSONB,
    last_transition_at TIMESTAMPTZ,
    last_notified_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ===== Per-host process snapshot =====
-- Latest top processes reported by each host's agent (one row per host).
CREATE TABLE IF NOT EXISTS host_processes (
    host_id INTEGER PRIMARY KEY REFERENCES hosts(id) ON DELETE CASCADE,
    collected_at TIMESTAMPTZ NOT NULL,
    processes JSONB NOT NULL DEFAULT '[]'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE host_processes
    ADD COLUMN IF NOT EXISTS total_count INTEGER CHECK (total_count >= 0),
    ADD COLUMN IF NOT EXISTS state_counts JSONB,
    ADD COLUMN IF NOT EXISTS interval_ms INTEGER CHECK (interval_ms > 0);

ALTER TABLE host_processes
    ADD COLUMN IF NOT EXISTS groups JSONB,
    ADD COLUMN IF NOT EXISTS cpu_cores INTEGER CHECK (cpu_cores > 0);


-- ===== Raw per-process history =====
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

-- ===== Hourly host process history =====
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
-- ===== load average + swap metrics =====
ALTER TABLE metrics
    ADD COLUMN IF NOT EXISTS load_avg FLOAT,
    ADD COLUMN IF NOT EXISTS swap_usage FLOAT;

ALTER TABLE metric_rollups_5m
    ADD COLUMN IF NOT EXISTS load_avg_avg FLOAT,
    ADD COLUMN IF NOT EXISTS load_avg_min FLOAT,
    ADD COLUMN IF NOT EXISTS load_avg_max FLOAT,
    ADD COLUMN IF NOT EXISTS swap_usage_avg FLOAT,
    ADD COLUMN IF NOT EXISTS swap_usage_min FLOAT,
    ADD COLUMN IF NOT EXISTS swap_usage_max FLOAT;

ALTER TABLE metric_rollups_1h
    ADD COLUMN IF NOT EXISTS load_avg_avg FLOAT,
    ADD COLUMN IF NOT EXISTS load_avg_min FLOAT,
    ADD COLUMN IF NOT EXISTS load_avg_max FLOAT,
    ADD COLUMN IF NOT EXISTS swap_usage_avg FLOAT,
    ADD COLUMN IF NOT EXISTS swap_usage_min FLOAT,
    ADD COLUMN IF NOT EXISTS swap_usage_max FLOAT;

-- Phase 4: APM alerting.
-- Safe to run more than once.

-- Scope and tuning for APM rules. NULL host_id = every host the user owns;
-- NULL service_name / route = no filter on that dimension.
ALTER TABLE alert_rules
  ADD COLUMN IF NOT EXISTS host_id INTEGER REFERENCES hosts(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS service_name VARCHAR(255),
  ADD COLUMN IF NOT EXISTS route VARCHAR(255),
  ADD COLUMN IF NOT EXISTS window_minutes INTEGER NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS min_requests INTEGER NOT NULL DEFAULT 20;

CREATE INDEX IF NOT EXISTS idx_alert_rules_apm
  ON alert_rules (metric_name, is_active)
  WHERE metric_name LIKE 'apm\_%';

-- Remember which alert row a firing rule opened so recovery can close it.
ALTER TABLE alert_rule_states
  ADD COLUMN IF NOT EXISTS open_alert_id INTEGER,
  ADD COLUMN IF NOT EXISTS last_value DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS last_notified_at TIMESTAMPTZ;

-- APM alerts live in the same history table as host metric alerts.
ALTER TABLE alerts
  ADD COLUMN IF NOT EXISTS rule_id INTEGER,
  ADD COLUMN IF NOT EXISTS service_name VARCHAR(255),
  ADD COLUMN IF NOT EXISTS route VARCHAR(255),
  ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ;

-- Route-level anomalies use the existing anomalies table.
ALTER TABLE anomalies
  ADD COLUMN IF NOT EXISTS service_name VARCHAR(255),
  ADD COLUMN IF NOT EXISTS route VARCHAR(255);

CREATE INDEX IF NOT EXISTS idx_anomalies_host_route_timestamp
  ON anomalies (host_id, route, timestamp DESC)
  WHERE route IS NOT NULL;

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

-- Per-route p95 baseline, recomputed by the baseline job.
-- service_name is '' when the route has no service.
CREATE TABLE IF NOT EXISTS apm_route_baselines (
  host_id INTEGER NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
  service_name VARCHAR(255) NOT NULL DEFAULT '',
  route VARCHAR(255) NOT NULL,
  mean_p95 DOUBLE PRECISION NOT NULL,
  stddev_p95 DOUBLE PRECISION NOT NULL,
  sample_count INTEGER NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (host_id, service_name, route)
);

-- APM route metric baselines (migrations/20261205_apm_route_metric_baselines.sql)
CREATE TABLE IF NOT EXISTS apm_route_metric_baselines (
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
-- Anomaly detection quality (migrations/20261204_anomaly_detection_quality.sql)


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

-- Watched-process alert rules and per-process evaluation state.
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

-- Alert thresholds, correctness fixes
-- (see migrations/20261215_alert_rule_correctness.sql).
BEGIN;

-- Rules carry their own severity. The backfill runs only when the column is
-- first added, so a severity the user chose later is never overwritten.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'alert_rules'
      AND column_name = 'severity'
  ) THEN
    ALTER TABLE alert_rules
      ADD COLUMN severity VARCHAR(10) NOT NULL DEFAULT 'warning'
      CONSTRAINT alert_rules_severity_check
      CHECK (severity IN ('warning', 'critical'));

    -- Rules that only fire at 90% usage or above already raised Critical alerts.
    UPDATE alert_rules
       SET severity = 'critical'
     WHERE metric_name IN ('cpu_usage', 'memory_usage', 'disk_usage', 'swap_usage')
       AND operator IN ('>', '>=')
       AND threshold >= 90;
  END IF;
END $$;

-- Close a rule's open alerts when the rule is deleted, disabled or pointed at
-- something else. Nothing would ever resolve them afterwards.
CREATE OR REPLACE FUNCTION reset_alert_rule_state() RETURNS trigger AS $$
BEGIN
  UPDATE alerts
     SET resolved_at = NOW()
   WHERE rule_id = OLD.id
     AND process_pid IS NULL
     AND resolved_at IS NULL;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  DELETE FROM alert_rule_states WHERE rule_id = NEW.id;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_alert_rule_state_reset ON alert_rules;

CREATE TRIGGER trg_alert_rule_state_reset
AFTER UPDATE OF is_active, host_id, metric_name, service_name, route ON alert_rules
FOR EACH ROW
WHEN (
  OLD.is_active IS DISTINCT FROM NEW.is_active
  OR OLD.host_id IS DISTINCT FROM NEW.host_id
  OR OLD.metric_name IS DISTINCT FROM NEW.metric_name
  OR OLD.service_name IS DISTINCT FROM NEW.service_name
  OR OLD.route IS DISTINCT FROM NEW.route
)
EXECUTE PROCEDURE reset_alert_rule_state();

DROP TRIGGER IF EXISTS trg_alert_rule_delete ON alert_rules;

CREATE TRIGGER trg_alert_rule_delete
AFTER DELETE ON alert_rules
FOR EACH ROW
EXECUTE PROCEDURE reset_alert_rule_state();

-- Repair existing data.

-- 1. A host rule that is breaching right now has an alert that was never linked
--    to it. Link the newest matching one, so recovery can close it and no
--    duplicate alert is sent.
WITH matches AS (
  SELECT s.host_id, s.rule_id, a.id AS alert_id
  FROM alert_rule_states s
  JOIN alert_rules r ON r.id = s.rule_id
  CROSS JOIN LATERAL (
    SELECT id
    FROM alerts
    WHERE host_id = s.host_id
      AND metric_name = r.metric_name
      AND average_value = r.threshold
      AND rule_id IS NULL
      AND resolved_at IS NULL
    ORDER BY timestamp DESC, id DESC
    LIMIT 1
  ) a
  WHERE s.is_breaching = true
    AND s.open_alert_id IS NULL
    AND r.is_active = true
    AND r.metric_name NOT LIKE 'apm\_%'
), linked AS (
  UPDATE alert_rule_states s
     SET open_alert_id = m.alert_id
    FROM matches m
   WHERE s.host_id = m.host_id AND s.rule_id = m.rule_id
  RETURNING s.rule_id, m.alert_id
)
UPDATE alerts a
   SET rule_id = l.rule_id
  FROM linked l
 WHERE a.id = l.alert_id;

-- 2. A breaching state with no alert to close is reset, so the next sample
--    opens a tracked one.
UPDATE alert_rule_states
   SET is_breaching = false, consecutive_breaches = 0, updated_at = NOW()
 WHERE is_breaching = true
   AND open_alert_id IS NULL;

-- 3. Host recovery events are not open problems, and neither are the offline
--    events that were already followed by a recovery.
UPDATE alerts
   SET resolved_at = timestamp
 WHERE metric_name = 'host_recovered'
   AND resolved_at IS NULL;

UPDATE alerts o
   SET resolved_at = (
         SELECT MIN(r.timestamp)
         FROM alerts r
         WHERE r.host_id = o.host_id
           AND r.metric_name = 'host_recovered'
           AND (r.timestamp, r.id) > (o.timestamp, o.id)
       )
 WHERE o.metric_name = 'host_offline'
   AND o.resolved_at IS NULL;

-- 4. Every other open rule alert that no active, breaching rule points at can
--    never be resolved by evaluation.
UPDATE alerts a
   SET resolved_at = NOW()
 WHERE a.resolved_at IS NULL
   AND a.process_pid IS NULL
   AND a.metric_name NOT IN ('host_offline', 'host_recovered')
   AND NOT EXISTS (
     SELECT 1
     FROM alert_rule_states s
     JOIN alert_rules r ON r.id = s.rule_id
     WHERE s.open_alert_id = a.id
       AND s.is_breaching = true
       AND r.is_active = true
   );

COMMIT;


-- Tier 2: durable notifications and alert history indexes.
-- Alert Thresholds, tier 2: durable notifications, maintenance pairing and
-- history indexes. Safe to run more than once.

-- Notifications are written here in the same transaction as the alert change
-- and delivered afterwards, so a failed send or a restart no longer loses them.
CREATE TABLE IF NOT EXISTS alert_notification_outbox (
    id BIGSERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- Messages with the same key are delivered in order (host + rule).
    group_key TEXT NOT NULL,
    event JSONB NOT NULL,
    status VARCHAR(12) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sent', 'failed', 'suppressed')),
    -- NULL = every active channel. After a partial failure only the channels
    -- that failed are retried, so the others do not get a duplicate.
    pending_channel_ids INTEGER[],
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_alert_outbox_due
    ON alert_notification_outbox (next_attempt_at)
    WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_alert_outbox_group_pending
    ON alert_notification_outbox (group_key, id)
    WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_alert_outbox_finished
    ON alert_notification_outbox (finished_at)
    WHERE status <> 'pending';

-- FALSE while a triggered alert was muted by a maintenance window, so its
-- recovery is not announced either. Existing open alerts were announced.
ALTER TABLE alert_rule_states
    ADD COLUMN IF NOT EXISTS trigger_notified BOOLEAN NOT NULL DEFAULT TRUE;

-- Alert History filters and retention.
CREATE INDEX IF NOT EXISTS idx_alerts_timestamp
    ON alerts (timestamp);

CREATE INDEX IF NOT EXISTS idx_alerts_host_metric_timestamp
    ON alerts (host_id, metric_name, timestamp DESC);


-- Alert Thresholds, tier 3: warning/critical thresholds, recovery threshold,
-- time-based duration, per-rule notification routing, no-data condition
-- (see migrations/20261216_alert_thresholds_tier3.sql).
-- Alert Thresholds, tier 3: warning/critical thresholds, recovery threshold,
-- time-based duration, per-rule notification routing and re-notify interval,
-- and a "no data" condition. Safe to run more than once.

BEGIN;

-- 17. Warning and critical thresholds. `threshold` stays the warning level;
--     `critical_threshold` is the optional higher (or, for < and <=, lower)
--     level. The backfill runs only when the column is first added.
--     Before this change a warning rule on a percentage metric escalated to
--     Critical at 90% in code; the same behaviour is now stored on the rule.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'alert_rules'
      AND column_name = 'critical_threshold'
  ) THEN
    ALTER TABLE alert_rules ADD COLUMN critical_threshold DOUBLE PRECISION;

    UPDATE alert_rules
       SET critical_threshold = 90
     WHERE metric_name IN ('cpu_usage', 'memory_usage', 'disk_usage', 'swap_usage')
       AND operator IN ('>', '>=')
       AND severity = 'warning'
       AND threshold < 90;
  END IF;
END $$;

-- 18. Recovery threshold. NULL = recover as soon as the condition clears.
-- 19. Time-based duration. NULL = use the sample count in `duration`.
-- 21. Notification routing and re-notify interval (NULL = never re-notify).
-- 22. No data. NULL = do not watch for missing data.
ALTER TABLE alert_rules
  ADD COLUMN IF NOT EXISTS recovery_threshold DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS duration_seconds INTEGER,
  ADD COLUMN IF NOT EXISTS notification_routing VARCHAR(8) NOT NULL DEFAULT 'ALL',
  ADD COLUMN IF NOT EXISTS renotify_minutes INTEGER,
  ADD COLUMN IF NOT EXISTS no_data_minutes INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'alert_rules_duration_seconds_check'
      AND conrelid = 'alert_rules'::regclass
  ) THEN
    ALTER TABLE alert_rules
      ADD CONSTRAINT alert_rules_duration_seconds_check
      CHECK (duration_seconds IS NULL OR duration_seconds BETWEEN 1 AND 86400);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'alert_rules_notification_routing_check'
      AND conrelid = 'alert_rules'::regclass
  ) THEN
    ALTER TABLE alert_rules
      ADD CONSTRAINT alert_rules_notification_routing_check
      CHECK (notification_routing IN ('ALL', 'SELECTED'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'alert_rules_renotify_minutes_check'
      AND conrelid = 'alert_rules'::regclass
  ) THEN
    ALTER TABLE alert_rules
      ADD CONSTRAINT alert_rules_renotify_minutes_check
      CHECK (renotify_minutes IS NULL OR renotify_minutes BETWEEN 5 AND 10080);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'alert_rules_no_data_minutes_check'
      AND conrelid = 'alert_rules'::regclass
  ) THEN
    ALTER TABLE alert_rules
      ADD CONSTRAINT alert_rules_no_data_minutes_check
      CHECK (no_data_minutes IS NULL OR no_data_minutes BETWEEN 1 AND 1440);
  END IF;
END $$;

-- 21. The channels a rule is routed to when notification_routing = 'SELECTED'.
CREATE TABLE IF NOT EXISTS alert_rule_notification_channels (
    rule_id INTEGER NOT NULL
        REFERENCES alert_rules(id) ON DELETE CASCADE,
    channel_id INTEGER NOT NULL
        REFERENCES notification_channels(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (rule_id, channel_id)
);

CREATE INDEX IF NOT EXISTS idx_alert_rule_notification_channels_channel
    ON alert_rule_notification_channels (channel_id);

-- 19. When the current run of breaching samples began (sample time, not
--     wall-clock time) and when the latest breaching sample arrived.
-- 22. The open "no data" alert for this rule and host, and whether its
--     notification was actually sent (FALSE when muted by maintenance).
ALTER TABLE alert_rule_states
    ADD COLUMN IF NOT EXISTS breach_started_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS last_breach_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS no_data_alert_id INTEGER,
    ADD COLUMN IF NOT EXISTS no_data_notified BOOLEAN NOT NULL DEFAULT TRUE;

-- 22. Tells a threshold alert from a "no data" alert in Alert History.
ALTER TABLE alerts
    ADD COLUMN IF NOT EXISTS kind VARCHAR(10) NOT NULL DEFAULT 'threshold';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'alerts_kind_check'
      AND conrelid = 'alerts'::regclass
  ) THEN
    ALTER TABLE alerts
      ADD CONSTRAINT alerts_kind_check
      CHECK (kind IN ('threshold', 'no_data'));
  END IF;
END $$;

-- The no-data check looks up the newest observation per host and metric.
CREATE INDEX IF NOT EXISTS idx_alert_rules_no_data
    ON alert_rules (user_id)
    WHERE no_data_minutes IS NOT NULL AND is_active = true;

COMMIT;

-- Alert History, tier 2: lowercase severity, indexes for keyset pagination and
-- the filters, and a timeline of what happened to each alert.
-- Safe to run more than once.

BEGIN;

-- Severity is stored lowercase. The trigger normalizes whatever a writer sends
-- and the CHECK constraint rejects anything else.
CREATE OR REPLACE FUNCTION alerts_normalize_severity() RETURNS trigger AS $$
BEGIN
  NEW.severity := lower(btrim(NEW.severity));
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS alerts_normalize_severity ON alerts;
CREATE TRIGGER alerts_normalize_severity
  BEFORE INSERT OR UPDATE OF severity ON alerts
  FOR EACH ROW EXECUTE FUNCTION alerts_normalize_severity();

UPDATE alerts
   SET severity = CASE
         WHEN lower(btrim(severity)) IN ('warning', 'critical', 'info')
           THEN lower(btrim(severity))
         ELSE 'warning'
       END
 WHERE severity NOT IN ('warning', 'critical', 'info');

ALTER TABLE alerts ALTER COLUMN severity SET DEFAULT 'warning';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'alerts_severity_check'
      AND conrelid = 'alerts'::regclass
  ) THEN
    ALTER TABLE alerts
      ADD CONSTRAINT alerts_severity_check
      CHECK (severity IN ('warning', 'critical', 'info'));
  END IF;
END $$;

-- Keyset pagination orders by (timestamp, id), so timestamp must not be empty.
UPDATE alerts SET timestamp = NOW() WHERE timestamp IS NULL;
ALTER TABLE alerts ALTER COLUMN timestamp SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_alerts_host_time_id
  ON alerts (host_id, timestamp DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_alerts_open
  ON alerts (host_id, timestamp DESC, id DESC)
  WHERE resolved_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_alerts_host_severity_time
  ON alerts (host_id, severity, timestamp DESC, id DESC);

-- Replaced by idx_alerts_host_time_id.
DROP INDEX IF EXISTS idx_alerts_host_timestamp;

-- Timeline of each alert. Existing alerts are backfilled once, when the table
-- is created. Their severity at trigger time is unknown (an escalation used to
-- overwrite it), so it is left empty.
DO $$
BEGIN
  IF to_regclass('alert_events') IS NULL THEN
    CREATE TABLE alert_events (
      id BIGSERIAL PRIMARY KEY,
      alert_id INTEGER NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
      host_id INTEGER NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
      event_type VARCHAR(12) NOT NULL
        CHECK (event_type IN ('trigger', 'escalate', 'acknowledge', 'resolve')),
      severity VARCHAR(20),
      metric_value DOUBLE PRECISION,
      threshold_value DOUBLE PRECISION,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    INSERT INTO alert_events (alert_id, host_id, event_type, user_id, created_at)
    SELECT e.alert_id, e.host_id, e.event_type, e.user_id, e.created_at
    FROM (
      SELECT id AS alert_id, host_id, 'trigger' AS event_type,
             NULL::int AS user_id, timestamp AS created_at, 1 AS step
      FROM alerts
      UNION ALL
      SELECT id, host_id, 'acknowledge', acknowledged_by, acknowledged_at, 2
      FROM alerts WHERE acknowledged_at IS NOT NULL
      UNION ALL
      SELECT id, host_id, 'resolve', NULL, resolved_at, 3
      FROM alerts WHERE resolved_at IS NOT NULL
    ) e
    JOIN alerts a ON a.id = e.alert_id
    WHERE e.host_id IS NOT NULL
      AND a.metric_name IS DISTINCT FROM 'host_recovered'
    ORDER BY e.created_at, e.alert_id, e.step;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_alert_events_alert
  ON alert_events (alert_id, id);

-- Used by the "has anything changed?" check the page polls.
CREATE INDEX IF NOT EXISTS idx_alert_events_host
  ON alert_events (host_id, id DESC);

-- Written by the database, so every kind of alert is covered and an event is
-- saved in the same transaction as the change it describes.
CREATE OR REPLACE FUNCTION alerts_record_event() RETURNS trigger AS $$
BEGIN
  -- host_recovered is not an alert of its own: it shows as the resolve event
  -- of the host_offline alert.
  IF NEW.host_id IS NULL OR NEW.metric_name IS NOT DISTINCT FROM 'host_recovered' THEN
    RETURN NULL;
  END IF;

  IF TG_OP = 'INSERT' THEN
    INSERT INTO alert_events
      (alert_id, host_id, event_type, severity, metric_value, threshold_value, created_at)
    VALUES
      (NEW.id, NEW.host_id, 'trigger', NEW.severity, NEW.metric_value,
       NEW.average_value, NEW.timestamp);
    RETURN NULL;
  END IF;

  IF OLD.severity <> 'critical' AND NEW.severity = 'critical' THEN
    INSERT INTO alert_events
      (alert_id, host_id, event_type, severity, metric_value, threshold_value)
    VALUES
      (NEW.id, NEW.host_id, 'escalate', NEW.severity, NEW.metric_value,
       NEW.average_value);
  END IF;

  IF OLD.acknowledged_at IS NULL AND NEW.acknowledged_at IS NOT NULL THEN
    INSERT INTO alert_events
      (alert_id, host_id, event_type, severity, user_id, created_at)
    VALUES
      (NEW.id, NEW.host_id, 'acknowledge', NEW.severity, NEW.acknowledged_by,
       NEW.acknowledged_at);
  END IF;

  IF OLD.resolved_at IS NULL AND NEW.resolved_at IS NOT NULL THEN
    INSERT INTO alert_events
      (alert_id, host_id, event_type, severity, created_at)
    VALUES
      (NEW.id, NEW.host_id, 'resolve', NEW.severity, NEW.resolved_at);
  END IF;

  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS alerts_record_event ON alerts;
CREATE TRIGGER alerts_record_event
  AFTER INSERT OR UPDATE OF severity, acknowledged_at, resolved_at ON alerts
  FOR EACH ROW EXECUTE FUNCTION alerts_record_event();

COMMIT;

-- Alert History, tier 3: acknowledgement notes and undo, the rule as it was
-- when an alert opened, and the alert each notification belongs to.
-- Safe to run more than once.

BEGIN;

ALTER TABLE alerts
  ADD COLUMN IF NOT EXISTS ack_note VARCHAR(500),
  ADD COLUMN IF NOT EXISTS rule_snapshot JSONB;

ALTER TABLE alert_notification_outbox
  ADD COLUMN IF NOT EXISTS alert_id INTEGER
    REFERENCES alerts(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_outbox_alert
  ON alert_notification_outbox (alert_id, id)
  WHERE alert_id IS NOT NULL;

-- Undo adds one more kind of timeline event.
ALTER TABLE alert_events ALTER COLUMN event_type TYPE VARCHAR(16);
ALTER TABLE alert_events ADD COLUMN IF NOT EXISTS note VARCHAR(500);
ALTER TABLE alert_events DROP CONSTRAINT IF EXISTS alert_events_event_type_check;
ALTER TABLE alert_events
  ADD CONSTRAINT alert_events_event_type_check
  CHECK (event_type IN ('trigger', 'escalate', 'acknowledge', 'unacknowledge', 'resolve'));

-- Copies the rule onto the alert, so later edits do not rewrite history.
CREATE OR REPLACE FUNCTION alerts_snapshot_rule() RETURNS trigger AS $$
BEGIN
  IF NEW.rule_id IS NULL OR NEW.rule_snapshot IS NOT NULL THEN
    RETURN NEW;
  END IF;

  IF left(NEW.metric_name, 8) = 'process_' THEN
    SELECT to_jsonb(r) - 'user_id' INTO NEW.rule_snapshot
      FROM watched_process_rules r WHERE r.id = NEW.rule_id;
  ELSE
    SELECT to_jsonb(r) - 'user_id' INTO NEW.rule_snapshot
      FROM alert_rules r WHERE r.id = NEW.rule_id;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS alerts_snapshot_rule ON alerts;
CREATE TRIGGER alerts_snapshot_rule
  BEFORE INSERT ON alerts
  FOR EACH ROW EXECUTE FUNCTION alerts_snapshot_rule();

-- A note belongs to an acknowledgement and goes when it does.
CREATE OR REPLACE FUNCTION alerts_clear_ack_note() RETURNS trigger AS $$
BEGIN
  IF NEW.acknowledged_at IS NULL THEN
    NEW.ack_note := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS alerts_clear_ack_note ON alerts;
CREATE TRIGGER alerts_clear_ack_note
  BEFORE UPDATE OF acknowledged_at ON alerts
  FOR EACH ROW EXECUTE FUNCTION alerts_clear_ack_note();

CREATE OR REPLACE FUNCTION alerts_record_event() RETURNS trigger AS $$
BEGIN
  IF NEW.host_id IS NULL OR NEW.metric_name IS NOT DISTINCT FROM 'host_recovered' THEN
    RETURN NULL;
  END IF;

  IF TG_OP = 'INSERT' THEN
    INSERT INTO alert_events
      (alert_id, host_id, event_type, severity, metric_value, threshold_value, created_at)
    VALUES
      (NEW.id, NEW.host_id, 'trigger', NEW.severity, NEW.metric_value,
       NEW.average_value, NEW.timestamp);
    RETURN NULL;
  END IF;

  IF OLD.severity <> 'critical' AND NEW.severity = 'critical' THEN
    INSERT INTO alert_events
      (alert_id, host_id, event_type, severity, metric_value, threshold_value)
    VALUES
      (NEW.id, NEW.host_id, 'escalate', NEW.severity, NEW.metric_value,
       NEW.average_value);
  END IF;

  IF OLD.acknowledged_at IS NULL AND NEW.acknowledged_at IS NOT NULL THEN
    INSERT INTO alert_events
      (alert_id, host_id, event_type, severity, user_id, note, created_at)
    VALUES
      (NEW.id, NEW.host_id, 'acknowledge', NEW.severity, NEW.acknowledged_by,
       NEW.ack_note, NEW.acknowledged_at);
  END IF;

  -- An escalation also clears the acknowledgement; that is not an undo.
  IF OLD.acknowledged_at IS NOT NULL AND NEW.acknowledged_at IS NULL
     AND OLD.severity = NEW.severity THEN
    INSERT INTO alert_events
      (alert_id, host_id, event_type, severity, user_id)
    VALUES
      (NEW.id, NEW.host_id, 'unacknowledge', NEW.severity, OLD.acknowledged_by);
  END IF;

  IF OLD.resolved_at IS NULL AND NEW.resolved_at IS NOT NULL THEN
    INSERT INTO alert_events
      (alert_id, host_id, event_type, severity, created_at)
    VALUES
      (NEW.id, NEW.host_id, 'resolve', NEW.severity, NEW.resolved_at);
  END IF;

  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

COMMIT;

-- (see migrations/20261219_process_alert_maintenance.sql)
-- Process alerts that start during a maintenance window are announced after it
-- ends. Existing rows count as already announced, so nothing old is re-sent.
ALTER TABLE process_alert_rule_states
    ADD COLUMN IF NOT EXISTS trigger_notified BOOLEAN NOT NULL DEFAULT TRUE;

-- (see migrations/20261220_maintenance_hosts_and_schedules.sql)
-- Recurring maintenance schedules (weekly, in a chosen time zone).
CREATE TABLE IF NOT EXISTS maintenance_schedules (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  monitor_id INTEGER REFERENCES monitors(id) ON DELETE CASCADE,
  host_id INTEGER REFERENCES hosts(id) ON DELETE CASCADE,
  reason VARCHAR(200),
  weekdays SMALLINT[] NOT NULL,
  start_time TIME NOT NULL,
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes BETWEEN 1 AND 1440),
  timezone VARCHAR(64) NOT NULL,
  generated_through DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  cancelled_at TIMESTAMPTZ,
  CHECK (monitor_id IS NULL OR host_id IS NULL)
);

-- Host-level windows, and the schedule an occurrence came from. A window with
-- neither monitor_id nor host_id covers everything.
ALTER TABLE maintenance_windows
  ADD COLUMN IF NOT EXISTS host_id INTEGER REFERENCES hosts(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS schedule_id INTEGER
    REFERENCES maintenance_schedules(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS occurrence_date DATE;

ALTER TABLE maintenance_windows
  DROP CONSTRAINT IF EXISTS maintenance_windows_one_target;
ALTER TABLE maintenance_windows
  ADD CONSTRAINT maintenance_windows_one_target
  CHECK (monitor_id IS NULL OR host_id IS NULL);

CREATE UNIQUE INDEX IF NOT EXISTS idx_maintenance_windows_occurrence
  ON maintenance_windows (schedule_id, occurrence_date);
CREATE INDEX IF NOT EXISTS idx_maintenance_windows_host
  ON maintenance_windows (host_id);
CREATE INDEX IF NOT EXISTS idx_maintenance_schedules_user
  ON maintenance_schedules (user_id) WHERE cancelled_at IS NULL;

CREATE TABLE IF NOT EXISTS service_groups (
    id BIGSERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(120) NOT NULL,
    description VARCHAR(500),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT service_groups_name_not_empty
        CHECK (length(trim(name)) BETWEEN 1 AND 120)
);

CREATE INDEX IF NOT EXISTS idx_service_groups_user
    ON service_groups (user_id, name, id);

CREATE TABLE IF NOT EXISTS service_group_members (
    id BIGSERIAL PRIMARY KEY,
    group_id BIGINT NOT NULL
        REFERENCES service_groups(id) ON DELETE CASCADE,
    resource_type VARCHAR(10) NOT NULL
        CHECK (resource_type IN ('monitor', 'host', 'apm')),
    monitor_id INTEGER REFERENCES monitors(id) ON DELETE CASCADE,
    host_id INTEGER REFERENCES hosts(id) ON DELETE CASCADE,
    service_name VARCHAR(100),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT service_group_members_resource_identity CHECK (
        (
            resource_type = 'monitor'
            AND monitor_id IS NOT NULL
            AND host_id IS NULL
            AND service_name IS NULL
        )
        OR
        (
            resource_type = 'host'
            AND monitor_id IS NULL
            AND host_id IS NOT NULL
            AND service_name IS NULL
        )
        OR
        (
            resource_type = 'apm'
            AND monitor_id IS NULL
            AND host_id IS NOT NULL
            AND service_name IS NOT NULL
            AND length(trim(service_name)) BETWEEN 1 AND 100
        )
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_service_group_members_monitor
    ON service_group_members (group_id, monitor_id)
    WHERE resource_type = 'monitor';

CREATE UNIQUE INDEX IF NOT EXISTS idx_service_group_members_host
    ON service_group_members (group_id, host_id)
    WHERE resource_type = 'host';

CREATE UNIQUE INDEX IF NOT EXISTS idx_service_group_members_apm
    ON service_group_members (group_id, host_id, service_name)
    WHERE resource_type = 'apm';

CREATE INDEX IF NOT EXISTS idx_service_group_members_group
    ON service_group_members (group_id, id);

-- Last announced status of each user-defined service. Safe to run repeatedly.
CREATE TABLE IF NOT EXISTS service_group_alert_state (
    group_id BIGINT PRIMARY KEY
        REFERENCES service_groups(id) ON DELETE CASCADE,
    announced_status VARCHAR(10) NOT NULL DEFAULT 'Healthy',
    pending_status VARCHAR(10),
    notified BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Members behind the announced problem of each service group. Safe to run repeatedly.
ALTER TABLE service_group_alert_state
    ADD COLUMN IF NOT EXISTS causes TEXT[] NOT NULL DEFAULT '{}';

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


-- ===== Configuration Tier 2 (migrations/20261228_configuration_tier2.sql) =====
-- Configuration Tier 2. Safe to run more than once.

BEGIN;

-- Signed into every login token. Raising it signs out older sessions.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 0;

-- Lowercase existing account emails. Accounts that differ only by case or
-- spaces are left as they are: they hold separate data, so none can be merged
-- or removed automatically. They keep signing in with their exact spelling.
UPDATE users u
SET email = LOWER(BTRIM(u.email))
WHERE u.email <> LOWER(BTRIM(u.email))
  AND NOT EXISTS (
    SELECT 1 FROM users other
    WHERE other.id <> u.id
      AND LOWER(BTRIM(other.email)) = LOWER(BTRIM(u.email))
  );

CREATE INDEX IF NOT EXISTS idx_users_email_normalized
  ON users (LOWER(BTRIM(email)));

-- Email channels that already exist keep receiving alerts. This runs only when
-- the column is first added, so running the file again verifies nothing.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'notification_channels'
      AND column_name = 'email_verified_at'
  ) THEN
    ALTER TABLE notification_channels ADD COLUMN email_verified_at TIMESTAMPTZ;
    UPDATE notification_channels SET email_verified_at = NOW() WHERE type = 'email';
  END IF;
END $$;

ALTER TABLE notification_channels
  ADD COLUMN IF NOT EXISTS verification_code_hash VARCHAR(64),
  ADD COLUMN IF NOT EXISTS verification_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS verification_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_delivery_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_delivery_ok BOOLEAN,
  ADD COLUMN IF NOT EXISTS last_delivery_error TEXT;

COMMIT;

-- Configuration Tier 3: preferences, webhook signing and change history.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS timezone VARCHAR(64),
  ADD COLUMN IF NOT EXISTS log_retention_days INTEGER CHECK (log_retention_days > 0);

ALTER TABLE notification_channels
  ADD COLUMN IF NOT EXISTS signing_secret TEXT;

CREATE TABLE IF NOT EXISTS config_changes (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  action VARCHAR(60) NOT NULL,
  detail VARCHAR(200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_config_changes_user
  ON config_changes (user_id, id DESC);

-- Single-use links for forgotten passwords. Only a hash of each is stored.
CREATE TABLE IF NOT EXISTS password_reset_tokens (
    token_hash CHAR(64) PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_password_reset_user
    ON password_reset_tokens (user_id);

-- Team accounts: a member signs in with their own email and password and works
-- on the owner's data. Deleting the owner deletes the members.
ALTER TABLE users
    ADD COLUMN IF NOT EXISTS account_owner_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    ADD COLUMN IF NOT EXISTS role VARCHAR(10);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'users_team_role_check' AND conrelid = 'users'::regclass
    ) THEN
        ALTER TABLE users ADD CONSTRAINT users_team_role_check CHECK (
            (account_owner_id IS NULL AND role IS NULL)
            OR (account_owner_id IS NOT NULL AND role IS NOT NULL AND role IN ('viewer', 'editor'))
        );
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_users_account_owner
    ON users (account_owner_id) WHERE account_owner_id IS NOT NULL;

-- Shared state for running more than one backend instance. Safe to run again.

-- Rate limit counters. UNLOGGED: losing them in a database crash is harmless,
-- and it keeps the write on every limited request cheap.
CREATE UNLOGGED TABLE IF NOT EXISTS rate_limit_hits (
    key TEXT PRIMARY KEY,
    hits INTEGER NOT NULL,
    reset_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_hits_reset_at
    ON rate_limit_hits (reset_at);

-- The last schedule tick each background job ran for, so that a tick runs on
-- one instance only.
CREATE TABLE IF NOT EXISTS job_leases (
    job_name TEXT PRIMARY KEY,
    last_slot BIGINT NOT NULL
);

-- Two-factor sign-in (time-based one-time codes).
ALTER TABLE users
    ADD COLUMN IF NOT EXISTS totp_secret TEXT,
    ADD COLUMN IF NOT EXISTS totp_enabled_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS totp_last_step BIGINT,
    ADD COLUMN IF NOT EXISTS totp_recovery_hashes TEXT[];

-- Database-level separation of accounts. Signed-in requests run as the role
-- pulseiq_tenant with app.user_id set, and these policies then hide every other
-- account's rows, even from a query that forgets to filter. The table owner,
-- which runs migrations, jobs and agent ingestion, is not restricted.
-- Run this again after adding a table that belongs to an account.
DO $$
DECLARE
    item RECORD;
    condition TEXT;
    protected TEXT[];
    added BOOLEAN := TRUE;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pulseiq_tenant') THEN
        BEGIN
            CREATE ROLE pulseiq_tenant NOLOGIN;
        EXCEPTION WHEN duplicate_object OR unique_violation THEN
            NULL;
        END;
    END IF;

    IF NOT pg_has_role(current_user, 'pulseiq_tenant', 'MEMBER') THEN
        EXECUTE format('GRANT pulseiq_tenant TO %I', current_user);
    END IF;

    GRANT USAGE ON SCHEMA public TO pulseiq_tenant;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO pulseiq_tenant;
    GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO pulseiq_tenant;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO pulseiq_tenant;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
        GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO pulseiq_tenant;

    -- Tables that name their account. In alert_events, user_id is who acted,
    -- so it is matched through its alert and host below instead.
    FOR item IN
        SELECT c.table_name AS name
        FROM information_schema.columns c
        JOIN information_schema.tables t USING (table_schema, table_name)
        WHERE c.table_schema = 'public' AND c.column_name = 'user_id'
          AND t.table_type = 'BASE TABLE' AND c.table_name <> 'alert_events'
    LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', item.name);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', item.name);
        EXECUTE format(
            'CREATE POLICY tenant_isolation ON public.%I USING (user_id = NULLIF(current_setting(''app.user_id'', true), '''')::int)',
            item.name);
    END LOOP;

    SELECT array_agg(c.relname::text) INTO protected
    FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
      AND c.relname <> 'alert_events'
      AND EXISTS (SELECT 1 FROM pg_attribute a
                  WHERE a.attrelid = c.oid AND a.attname = 'user_id' AND NOT a.attisdropped);

    -- Tables that belong to an account through a parent row. A row is visible
    -- when every parent it names is visible, and it names at least one. Repeats
    -- until no further table is reached.
    WHILE added LOOP
        added := FALSE;

        FOR item IN
            SELECT child.relname::text AS name,
                   string_agg(format('%I IS NOT NULL', col.attname), ' OR '
                              ORDER BY col.attname) AS has_parent,
                   string_agg(format(
                       '(%1$I IS NULL OR EXISTS (SELECT 1 FROM public.%2$I p WHERE p.%3$I = %4$I.%1$I))',
                       col.attname, parent.relname, ref.attname, child.relname), ' AND '
                              ORDER BY col.attname) AS parents_visible
            FROM pg_constraint k
            JOIN pg_class child ON child.oid = k.conrelid
            JOIN pg_class parent ON parent.oid = k.confrelid
            JOIN pg_attribute col ON col.attrelid = k.conrelid AND col.attnum = k.conkey[1]
            JOIN pg_attribute ref ON ref.attrelid = k.confrelid AND ref.attnum = k.confkey[1]
            WHERE k.contype = 'f'
              AND child.relnamespace = 'public'::regnamespace
              AND parent.relname::text = ANY (protected)
              AND NOT child.relname::text = ANY (protected)
              AND child.relname <> 'users'
            GROUP BY child.relname
        LOOP
            condition := format('(%s) AND %s', item.has_parent, item.parents_visible);
            EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', item.name);
            EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', item.name);
            EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (%s)',
                           item.name, condition);
            protected := protected || item.name;
            added := TRUE;
        END LOOP;
    END LOOP;
END
$$;
