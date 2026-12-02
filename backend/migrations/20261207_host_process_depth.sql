-- Process depth: per-name group totals computed by the agent, and the host's
-- core count. The richer per-process fields live inside the existing JSON.
-- Both columns are nullable so snapshots from older agents keep working.
BEGIN;

ALTER TABLE host_processes
    ADD COLUMN IF NOT EXISTS groups JSONB,
    ADD COLUMN IF NOT EXISTS cpu_cores INTEGER CHECK (cpu_cores > 0);

COMMIT;
