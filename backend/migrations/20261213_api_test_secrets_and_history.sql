-- Secret variables are stored encrypted (AES-256-GCM); the column never
-- holds plain text and is never returned by the API.
ALTER TABLE api_tests
    ADD COLUMN IF NOT EXISTS secrets JSONB NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'api_tests_secrets_object'
    ) THEN
        ALTER TABLE api_tests
            ADD CONSTRAINT api_tests_secrets_object
            CHECK (jsonb_typeof(secrets) = 'object');
    END IF;
END $$;

-- Retention deletes by age across all tests.
CREATE INDEX IF NOT EXISTS idx_api_test_runs_started
    ON api_test_runs (started_at);
