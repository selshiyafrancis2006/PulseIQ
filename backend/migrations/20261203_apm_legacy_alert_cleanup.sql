-- One-time cleanup after removing the legacy APM alert engine.
-- Safe to run more than once.

-- Alerts the legacy engine opened were never resolved and carry no rule_id.
UPDATE alerts
   SET resolved_at = COALESCE(resolved_at, NOW())
 WHERE metric_name IN ('apm_p95_ms', 'apm_error_rate')
   AND rule_id IS NULL
   AND resolved_at IS NULL;

-- Breach states with no open alert came from the legacy engine. Reset them so
-- the rule engine re-evaluates: a rule still in breach opens a fresh, tracked
-- alert, and one that has recovered stays quiet.
UPDATE alert_rule_states s
   SET is_breaching = false,
       consecutive_breaches = 0,
       updated_at = NOW()
  FROM alert_rules r
 WHERE r.id = s.rule_id
   AND r.metric_name IN ('apm_p95_ms', 'apm_error_rate', 'apm_throughput_drop')
   AND s.is_breaching = true
   AND s.open_alert_id IS NULL;