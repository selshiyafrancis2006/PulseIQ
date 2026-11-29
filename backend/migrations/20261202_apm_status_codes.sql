BEGIN;

ALTER TABLE apm_rollups
    ADD COLUMN IF NOT EXISTS status_code_counts JSONB NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'apm_rollups_status_code_counts_object'
    ) THEN
        ALTER TABLE apm_rollups
            ADD CONSTRAINT apm_rollups_status_code_counts_object
            CHECK (jsonb_typeof(status_code_counts) = 'object');
    END IF;
END $$;

COMMIT;
