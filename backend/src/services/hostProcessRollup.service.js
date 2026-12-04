const pool = require('../config/db');

const RAW_RETENTION_HOURS = 26;
const ROLLUP_RETENTION_DAYS = 90;
// Start and exit events. The page shows up to 7 days, so never keep less.
const configuredEventDays = Number(process.env.PROCESS_EVENT_RETENTION_DAYS);
const EVENT_RETENTION_DAYS =
    Number.isInteger(configuredEventDays) && configuredEventDays >= 7
        ? configuredEventDays
        : 30;

async function rollupAndCleanupHostProcesses() {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(7003, 1)');

        // Rebuild completed UTC-hour buckets from retained raw samples.
        // Re-running this query updates existing buckets rather than duplicating them.
        const rollupResult = await client.query(
            `INSERT INTO host_process_rollups_1h (
                host_id,
                bucket_start,
                pid,
                started_at,
                started_at_key,
                name,
                avg_cpu,
                max_cpu,
                avg_memory_mb,
                max_memory_mb,
                sample_count,
                first_seen,
                last_seen
            )
            SELECT
                host_id,
                date_trunc('hour', collected_at, 'UTC'),
                pid,
                started_at,
                COALESCE(started_at, 'epoch'::timestamptz),
                (array_agg(name ORDER BY collected_at DESC))[1],
                AVG(cpu)::double precision,
                MAX(cpu)::double precision,
                AVG(memory_mb)::double precision,
                MAX(memory_mb)::integer,
                COUNT(*)::integer,
                MIN(collected_at),
                MAX(collected_at)
            FROM host_process_samples
            WHERE collected_at < date_trunc('hour', NOW(), 'UTC')
            GROUP BY
                host_id,
                date_trunc('hour', collected_at, 'UTC'),
                pid,
                started_at
            ON CONFLICT (
                host_id, bucket_start, pid, started_at_key
            ) DO UPDATE SET
                name = EXCLUDED.name,
                avg_cpu = EXCLUDED.avg_cpu,
                max_cpu = EXCLUDED.max_cpu,
                avg_memory_mb = EXCLUDED.avg_memory_mb,
                max_memory_mb = EXCLUDED.max_memory_mb,
                sample_count = EXCLUDED.sample_count,
                first_seen = EXCLUDED.first_seen,
                last_seen = EXCLUDED.last_seen
            -- Never replace a rollup with one built from fewer samples, for
            -- example late arrivals for an hour whose raw rows are gone.
            WHERE EXCLUDED.sample_count >= host_process_rollups_1h.sample_count`
        );

        // Delete raw rows only after the aggregation has succeeded, and only
        // whole UTC hours: a partly deleted hour would be rebuilt from what is
        // left. Raw rows therefore live up to an hour past the retention.
        const rawDeleted = await client.query(
            `DELETE FROM host_process_samples
             WHERE collected_at < date_trunc(
                 'hour', NOW() - ($1::int * INTERVAL '1 hour'), 'UTC'
             )`,
            [RAW_RETENTION_HOURS]
        );

        const rollupsDeleted = await client.query(
            `DELETE FROM host_process_rollups_1h
             WHERE bucket_start < NOW() - ($1::int * INTERVAL '1 day')`,
            [ROLLUP_RETENTION_DAYS]
        );

        const eventsDeleted = await client.query(
            `DELETE FROM host_process_events
             WHERE occurred_at < NOW() - ($1::int * INTERVAL '1 day')`,
            [EVENT_RETENTION_DAYS]
        );

        await client.query('COMMIT');

        return {
            eventsDeleted: eventsDeleted.rowCount,
            rolledUpRows: rollupResult.rowCount,
            rawDeleted: rawDeleted.rowCount,
            rollupsDeleted: rollupsDeleted.rowCount
        };
    } catch (err) {
        try {
            await client.query('ROLLBACK');
        } catch (rollbackError) {
            console.error('Process rollup rollback failed:', rollbackError);
        }

        throw err;
    } finally {
        client.release();
    }
}

module.exports = {
    rollupAndCleanupHostProcesses,
    RAW_RETENTION_HOURS,
    ROLLUP_RETENTION_DAYS,
    EVENT_RETENTION_DAYS
};
