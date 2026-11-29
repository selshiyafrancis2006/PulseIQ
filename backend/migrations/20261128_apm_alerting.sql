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
