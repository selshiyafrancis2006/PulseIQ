BEGIN;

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

COMMIT;
