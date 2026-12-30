const cron = require('node-cron');
const { runExclusive } = require('../services/jobLock.service');
const { cleanupTracingData } = require('../services/tracing.service');

// Daily cleanup of span and exception rows (TRACE_RETENTION_DAYS, default 7).
async function runTracingRetention() {
    try {
        const summary = await cleanupTracingData();
        console.log('Tracing retention complete:', summary);
    } catch (err) {
        console.error('Tracing retention error:', err);
    }
}

cron.schedule('30 3 * * *', () =>
    runExclusive('tracing-retention', runTracingRetention, { periodMs: 24 * 60 * 60 * 1000 }));
