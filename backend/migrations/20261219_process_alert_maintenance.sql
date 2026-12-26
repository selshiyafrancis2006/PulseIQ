-- Process alerts that start during a maintenance window are announced after it
-- ends. Existing rows count as already announced, so nothing old is re-sent.
ALTER TABLE process_alert_rule_states
    ADD COLUMN IF NOT EXISTS trigger_notified BOOLEAN NOT NULL DEFAULT TRUE;
