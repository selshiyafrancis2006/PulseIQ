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
