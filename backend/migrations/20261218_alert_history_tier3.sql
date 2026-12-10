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
