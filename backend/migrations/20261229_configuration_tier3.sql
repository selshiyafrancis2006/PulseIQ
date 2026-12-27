-- Configuration Tier 3: preferences, webhook signing and change history.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS timezone VARCHAR(64),
  ADD COLUMN IF NOT EXISTS log_retention_days INTEGER CHECK (log_retention_days > 0);

ALTER TABLE notification_channels
  ADD COLUMN IF NOT EXISTS signing_secret TEXT;

CREATE TABLE IF NOT EXISTS config_changes (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  action VARCHAR(60) NOT NULL,
  detail VARCHAR(200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_config_changes_user
  ON config_changes (user_id, id DESC);
