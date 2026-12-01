-- Anomaly detection quality: seasonal baselines, stored severity and
-- incident grouping.
--
-- Apply with:
--   psql -h localhost -U <db_user> -d pulseiq -f backend/migrations/20261204_anomaly_detection_quality.sql
-- Safe to run more than once.

BEGIN;

-- 1. One baseline per (host, metric, season slot).
--    season_type 'overall'      -> season_key 0
--    season_type 'hour_of_day'  -> season_key 0..23   (UTC hour)
--    season_type 'hour_of_week' -> season_key 0..167  (UTC day of week * 24 + hour, Sunday = 0)
ALTER TABLE metric_baselines
    ADD COLUMN IF NOT EXISTS season_type VARCHAR(16) NOT NULL DEFAULT 'overall',
    ADD COLUMN IF NOT EXISTS season_key SMALLINT NOT NULL DEFAULT 0;

DO $anomaly_quality$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'metric_baselines_season_check'
          AND conrelid = 'public.metric_baselines'::regclass
    ) THEN
        ALTER TABLE metric_baselines
            ADD CONSTRAINT metric_baselines_season_check
            CHECK (
                (season_type = 'overall'      AND season_key = 0)
             OR (season_type = 'hour_of_day'  AND season_key BETWEEN 0 AND 23)
             OR (season_type = 'hour_of_week' AND season_key BETWEEN 0 AND 167)
            );
    END IF;
END
$anomaly_quality$;

ALTER TABLE metric_baselines
    DROP CONSTRAINT IF EXISTS metric_baselines_host_id_metric_name_key;

CREATE UNIQUE INDEX IF NOT EXISTS idx_metric_baselines_slot
    ON metric_baselines (host_id, metric_name, season_type, season_key);

-- 2. Severity, source and incident end on anomalies.
--    ended_at is the end of the last anomalous bucket in the incident.
--    source is 'fast' (5-minute path) until the hourly pass confirms it.
ALTER TABLE anomalies
    ADD COLUMN IF NOT EXISTS severity VARCHAR(10) NOT NULL DEFAULT 'warning',
    ADD COLUMN IF NOT EXISTS source VARCHAR(10) NOT NULL DEFAULT 'hourly',
    ADD COLUMN IF NOT EXISTS ended_at TIMESTAMPTZ;

DO $anomaly_quality$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'anomalies_severity_check'
          AND conrelid = 'public.anomalies'::regclass
    ) THEN
        ALTER TABLE anomalies
            ADD CONSTRAINT anomalies_severity_check
            CHECK (severity IN ('warning', 'critical'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'anomalies_source_check'
          AND conrelid = 'public.anomalies'::regclass
    ) THEN
        ALTER TABLE anomalies
            ADD CONSTRAINT anomalies_source_check
            CHECK (source IN ('fast', 'hourly'));
    END IF;
END
$anomaly_quality$;

-- Existing rows: derive severity from the score with the default critical
-- threshold (5) and treat each old row as a one-hour incident.
UPDATE anomalies
SET severity = 'critical'
WHERE severity = 'warning'
  AND ABS(deviation_score) >= 5;

UPDATE anomalies
SET ended_at = bucket_start + INTERVAL '1 hour'
WHERE ended_at IS NULL
  AND bucket_start IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_anomalies_host_metric_ended
    ON anomalies (host_id, metric_name, ended_at DESC)
    WHERE bucket_start IS NOT NULL;

COMMIT;
