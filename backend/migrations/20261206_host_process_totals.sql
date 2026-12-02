-- Honest process totals: the agent reports the host's real process count,
-- the count per OS state, and how often it reports (used for staleness).
-- All three are nullable so snapshots from older agents keep working.
BEGIN;

ALTER TABLE host_processes
    ADD COLUMN IF NOT EXISTS total_count INTEGER CHECK (total_count >= 0),
    ADD COLUMN IF NOT EXISTS state_counts JSONB,
    ADD COLUMN IF NOT EXISTS interval_ms INTEGER CHECK (interval_ms > 0);

COMMIT;
