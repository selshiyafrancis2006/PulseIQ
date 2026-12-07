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
