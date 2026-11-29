-- Track signup-created default alert rules explicitly.
ALTER TABLE alert_rules
    ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT FALSE;
