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
