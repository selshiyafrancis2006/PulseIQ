-- Process alerts left open by a rule that was deleted, disabled or edited can
-- never be resolved by evaluation, because no state points at them any more.
-- Safe to run more than once. Data only: init.sql needs no change.
UPDATE alerts a
SET resolved_at = NOW()
WHERE a.process_pid IS NOT NULL
  AND a.resolved_at IS NULL
  AND NOT EXISTS (
      SELECT 1
      FROM process_alert_rule_states s
      JOIN watched_process_rules r ON r.id = s.rule_id
      WHERE s.open_alert_id = a.id
        AND s.is_breaching = TRUE
        AND r.is_active = TRUE
  );
