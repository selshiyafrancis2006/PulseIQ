-- Reconcile default alert rule provenance for databases with incomplete schemas.
BEGIN;

ALTER TABLE alert_rules
    ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT FALSE;

COMMIT;
