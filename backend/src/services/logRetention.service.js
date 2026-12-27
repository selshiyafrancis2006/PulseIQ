const db = require('../config/db');

const DEFAULT_DAYS = 7;
const BATCH_SIZE = 5000;

// 0 keeps logs forever. Anything that is not a whole number >= 0 falls back
// to the default.
function retentionDays(raw = process.env.LOG_RETENTION_DAYS) {
    if (raw === undefined || raw === '') return DEFAULT_DAYS;

    const value = Number(raw);

    return Number.isInteger(value) && value >= 0 ? value : DEFAULT_DAYS;
}

// Deletes in batches so a large backlog never holds one long transaction.
async function cleanupLogs({ days = retentionDays(), batchSize = BATCH_SIZE } = {}) {
    if (!Number.isSafeInteger(days) || days < 0 || days > 2147483647) {
        throw new TypeError('days must be a non-negative integer');
    }

    if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 2147483647) {
        throw new TypeError('batchSize must be a positive integer');
    }

    let deleted = 0;

    // Users who chose a shorter period than the server's.
    for (;;) {
        const result = await db.query(
            `DELETE FROM logs
             WHERE id IN (
                 SELECT logs.id FROM logs
                 JOIN users ON users.id = logs.user_id
                 WHERE users.log_retention_days IS NOT NULL
                   AND logs.created_at < NOW() - make_interval(days => users.log_retention_days)
                 LIMIT $1
             )`,
            [batchSize]
        );

        deleted += result.rowCount;

        if (result.rowCount < batchSize) break;
    }

    if (days === 0) return { deleted };

    for (;;) {
        const result = await db.query(
            `DELETE FROM logs
             WHERE id IN (
                 SELECT id FROM logs
                 WHERE created_at < NOW() - make_interval(days => $1)
                 LIMIT $2
             )`,
            [days, batchSize]
        );

        deleted += result.rowCount;

        if (result.rowCount < batchSize) return { deleted };
    }
}

module.exports = { retentionDays, cleanupLogs };
