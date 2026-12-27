-- Columns for logs sent by agents and applications.
ALTER TABLE logs
    ADD COLUMN IF NOT EXISTS host_id INTEGER REFERENCES hosts(id) ON DELETE CASCADE,
    ADD COLUMN IF NOT EXISTS event_id UUID,
    -- When the server stored the row. created_at is when the event happened.
    ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ DEFAULT NOW(),
    ADD COLUMN IF NOT EXISTS attributes JSONB,
    ADD COLUMN IF NOT EXISTS trace_id VARCHAR(32);

-- Makes a retried batch harmless. Rows without an event_id never conflict.
CREATE UNIQUE INDEX IF NOT EXISTS idx_logs_host_event
    ON logs (host_id, event_id);

DO $logs_level$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'logs_level_check' AND conrelid = 'public.logs'::regclass
    ) THEN
        ALTER TABLE logs
            ADD CONSTRAINT logs_level_check
            CHECK (level IN ('DEBUG', 'INFO', 'WARN', 'ERROR')) NOT VALID;
    END IF;
END $logs_level$;
