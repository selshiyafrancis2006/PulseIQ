BEGIN;

-- APM service model: every trace belongs to a service, optionally tagged with
-- the environment (production, staging, ...) and the deployed version.
-- Safe to re-run.

-- Earlier builds stored the service name in traces.service. Keep the data and
-- give the column its final name.
DO $$
BEGIN
  IF EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'traces' AND column_name = 'service'
     )
     AND NOT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'traces' AND column_name = 'service_name'
     ) THEN
    ALTER TABLE traces RENAME COLUMN service TO service_name;
  END IF;
END $$;

ALTER TABLE traces
  ADD COLUMN IF NOT EXISTS service_name VARCHAR(100),
  ADD COLUMN IF NOT EXISTS environment VARCHAR(50),
  ADD COLUMN IF NOT EXISTS service_version VARCHAR(50);

-- service_name defaults to the host's name. A column DEFAULT cannot look at
-- another table, so a trigger fills it for any insert that leaves it empty.
CREATE OR REPLACE FUNCTION set_trace_service_name() RETURNS trigger AS $$
BEGIN
  IF NEW.service_name IS NULL OR btrim(NEW.service_name) = '' THEN
    SELECT left(h.name, 100) INTO NEW.service_name
    FROM hosts h
    WHERE h.id = NEW.host_id;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_traces_service_name ON traces;

CREATE TRIGGER trg_traces_service_name
BEFORE INSERT ON traces
FOR EACH ROW
EXECUTE PROCEDURE set_trace_service_name();

-- Existing traces belong to the host's default service.
UPDATE traces t
SET service_name = left(h.name, 100)
FROM hosts h
WHERE h.id = t.host_id
  AND (t.service_name IS NULL OR btrim(t.service_name) = '');

CREATE INDEX IF NOT EXISTS idx_traces_host_service_timestamp
  ON traces (host_id, service_name, timestamp DESC);

-- The rollup table (APM Phase 2) gets the same columns. Skipped when that
-- table does not exist yet; add these columns to its CREATE TABLE instead.
DO $$
BEGIN
  IF to_regclass('apm_rollups') IS NOT NULL THEN

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'apm_rollups'
        AND column_name = 'service'
    ) AND NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'apm_rollups'
        AND column_name = 'service_name'
    ) THEN
      ALTER TABLE apm_rollups RENAME COLUMN service TO service_name;

    ELSIF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'apm_rollups'
        AND column_name = 'service'
    ) AND EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'apm_rollups'
        AND column_name = 'service_name'
    ) THEN
      UPDATE apm_rollups
      SET service_name = COALESCE(NULLIF(btrim(service_name), ''), service);

      ALTER TABLE apm_rollups
        DROP CONSTRAINT IF EXISTS uq_apm_rollups_bucket;

      ALTER TABLE apm_rollups DROP COLUMN service;

      ALTER TABLE apm_rollups
        ADD CONSTRAINT uq_apm_rollups_bucket
        UNIQUE NULLS NOT DISTINCT
        (host_id, bucket_start, method, route, service_name);
    END IF;

    ALTER TABLE apm_rollups
      ADD COLUMN IF NOT EXISTS service_name VARCHAR(100),
      ADD COLUMN IF NOT EXISTS environment VARCHAR(50),
      ADD COLUMN IF NOT EXISTS service_version VARCHAR(50);
  END IF;
END $$;

COMMIT;
