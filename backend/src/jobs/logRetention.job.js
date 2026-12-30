const cron = require('node-cron');
const { runExclusive } = require('../services/jobLock.service');
const { cleanupLogs } = require('../services/logRetention.service');

async function runLogRetentionJob() {
    try {
        const { deleted } = await cleanupLogs();

        if (deleted > 0) console.log(`Log retention removed ${deleted} rows`);
    } catch (error) {
        console.error('Log retention job failed:', error);
    }
}

// Hourly, and at startup to catch up after the server was down.
cron.schedule(
    '17 * * * *',
    () => runExclusive('log-retention', runLogRetentionJob, { periodMs: 60 * 60 * 1000 }),
    { noOverlap: true }
);
void runExclusive('log-retention', runLogRetentionJob);

module.exports = { runLogRetentionJob };
