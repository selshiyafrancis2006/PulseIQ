const cron = require('node-cron');
const { cleanupTracingData } = require('../services/tracing.service');

// Daily cleanup of span and exception rows (TRACE_RETENTION_DAYS, default 7).
cron.schedule('30 3 * * *', async () => {
    try {
        const summary = await cleanupTracingData();
        console.log('Tracing retention complete:', summary);
    } catch (err) {
        console.error('Tracing retention error:', err);
    }
});
