-- Status page Tier 2: public names, groups and ordering for services, and an
-- hourly rollup backfill so the 90-day uptime bars include existing history.
BEGIN;

ALTER TABLE status_page_monitors
    ADD COLUMN IF NOT EXISTS display_name VARCHAR(80),
    ADD COLUMN IF NOT EXISTS group_name VARCHAR(60),
    ADD COLUMN IF NOT EXISTS position INTEGER NOT NULL DEFAULT 0;

-- Hours that already have a rollup are left as they are.
INSERT INTO monitor_rollups_1h (
    monitor_id, bucket_start, total_checks, up_checks, maintenance_checks,
    avg_response_ms, min_response_ms, max_response_ms, p95_response_ms
)
SELECT
    mr.monitor_id,
    date_trunc('hour', mr.checked_at, 'UTC'),
    COUNT(*) FILTER (WHERE NOT mr.in_maintenance)::int,
    COUNT(*) FILTER (WHERE NOT mr.in_maintenance AND mr.status = 'UP')::int,
    COUNT(*) FILTER (WHERE mr.in_maintenance)::int,
    AVG(mr.response_time_ms) FILTER (WHERE NOT mr.in_maintenance),
    MIN(mr.response_time_ms) FILTER (WHERE NOT mr.in_maintenance),
    MAX(mr.response_time_ms) FILTER (WHERE NOT mr.in_maintenance),
    percentile_cont(0.95) WITHIN GROUP (ORDER BY mr.response_time_ms::float8)
        FILTER (WHERE NOT mr.in_maintenance AND mr.response_time_ms IS NOT NULL)
FROM monitor_results mr
WHERE mr.monitor_id IS NOT NULL
GROUP BY mr.monitor_id, date_trunc('hour', mr.checked_at, 'UTC')
ON CONFLICT (monitor_id, bucket_start) DO NOTHING;

COMMIT;
