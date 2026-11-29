const pool = require('../config/db');
const {
    rollupApm5Minute,
    TRACE_RETENTION_DAYS
} = require('./apmRollup.service');

const BUCKET_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const floorToBucket = (ms) => Math.floor(ms / BUCKET_MS) * BUCKET_MS;
const ceilToBucket = (ms) => Math.ceil(ms / BUCKET_MS) * BUCKET_MS;

// Rebuilds apm_rollups from raw traces for every completed five-minute bucket
// whose raw traces still exist. Rollup rows written before status-code
// counts existed get their counts filled in. The first bucket that is only
// partly covered by retained traces is skipped so it is never overwritten
// with a lower count. Safe to run repeatedly.
async function backfillApmRollups({
    db = pool,
    now = new Date(),
    chunkHours = 6,
    retentionDays = TRACE_RETENTION_DAYS
} = {}) {
    const from = ceilToBucket(now.getTime() - retentionDays * DAY_MS) + BUCKET_MS;
    const to = floorToBucket(now.getTime());
    const chunkMs = Math.max(1, chunkHours) * 60 * 60 * 1000;

    let chunks = 0;

    for (let start = from; start < to; start += chunkMs) {
        const end = Math.min(start + chunkMs, to);

        await rollupApm5Minute(db, {
            from: new Date(start),
            to: new Date(end)
        });
        chunks += 1;
    }

    return { from: new Date(from), to: new Date(to), chunks };
}

// Buckets that have requests but no status-code detail.
async function countRollupsMissingStatusCodes(db = pool) {
    const result = await db.query(
        `SELECT COUNT(*)::int AS missing
           FROM apm_rollups
          WHERE request_count > 0
            AND status_code_counts = '{}'::jsonb`
    );

    return result.rows[0].missing;
}

module.exports = { backfillApmRollups, countRollupsMissingStatusCodes };