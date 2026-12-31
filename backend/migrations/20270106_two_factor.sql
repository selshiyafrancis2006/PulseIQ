-- Two-factor sign-in (time-based one-time codes).
ALTER TABLE users
    ADD COLUMN IF NOT EXISTS totp_secret TEXT,
    ADD COLUMN IF NOT EXISTS totp_enabled_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS totp_last_step BIGINT,
    ADD COLUMN IF NOT EXISTS totp_recovery_hashes TEXT[];
