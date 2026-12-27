-- Configuration Tier 2. Safe to run more than once.

BEGIN;

-- Signed into every login token. Raising it signs out older sessions.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 0;

-- Lowercase existing account emails. Accounts that differ only by case or
-- spaces are left as they are: they hold separate data, so none can be merged
-- or removed automatically. They keep signing in with their exact spelling.
UPDATE users u
SET email = LOWER(BTRIM(u.email))
WHERE u.email <> LOWER(BTRIM(u.email))
  AND NOT EXISTS (
    SELECT 1 FROM users other
    WHERE other.id <> u.id
      AND LOWER(BTRIM(other.email)) = LOWER(BTRIM(u.email))
  );

CREATE INDEX IF NOT EXISTS idx_users_email_normalized
  ON users (LOWER(BTRIM(email)));

-- Email channels that already exist keep receiving alerts. This runs only when
-- the column is first added, so running the file again verifies nothing.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'notification_channels'
      AND column_name = 'email_verified_at'
  ) THEN
    ALTER TABLE notification_channels ADD COLUMN email_verified_at TIMESTAMPTZ;
    UPDATE notification_channels SET email_verified_at = NOW() WHERE type = 'email';
  END IF;
END $$;

ALTER TABLE notification_channels
  ADD COLUMN IF NOT EXISTS verification_code_hash VARCHAR(64),
  ADD COLUMN IF NOT EXISTS verification_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS verification_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_delivery_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_delivery_ok BOOLEAN,
  ADD COLUMN IF NOT EXISTS last_delivery_error TEXT;

COMMIT;
