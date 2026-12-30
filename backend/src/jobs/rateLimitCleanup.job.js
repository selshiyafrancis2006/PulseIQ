const cron = require('node-cron');
const { cleanupRateLimits } = require('../middleware/rateLimitStore');
const { runExclusive } = require('../services/jobLock.service');

async function runRateLimitCleanupJob() {
    try {
        await cleanupRateLimits();
    } catch (error) {
        console.error('Rate limit cleanup failed:', error.message);
    }
}

cron.schedule(
    '*/10 * * * *',
    () => runExclusive('rate-limit-cleanup', runRateLimitCleanupJob, { periodMs: 10 * 60 * 1000 }),
    { noOverlap: true }
);

module.exports = { runRateLimitCleanupJob };
