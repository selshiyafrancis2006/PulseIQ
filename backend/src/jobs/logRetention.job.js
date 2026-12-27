const cron = require('node-cron');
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
cron.schedule('17 * * * *', runLogRetentionJob, { noOverlap: true });
void runLogRetentionJob();

module.exports = { runLogRetentionJob };
