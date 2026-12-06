-- Alert thresholds, correctness fixes. Safe to run more than once.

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

