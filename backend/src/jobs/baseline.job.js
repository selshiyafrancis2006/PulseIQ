const cron = require('node-cron');
const {
    recomputeBaselines
} = require('../services/baseline.service');
const {
    recomputeApmBaselines
} = require('../services/apmAlerting.service');

// Baseline recomputation â€” runs every 30 minutes
cron.schedule('*/30 * * * *', async () => {
    try {
        await recomputeBaselines();
        console.log('Metric baseline recomputation complete');
    } catch (err) {
        console.error('Baseline recomputation error:', err);
    }
});

// Route-level APM latency baselines â€” runs every 30 minutes
cron.schedule('*/30 * * * *', async () => {
    try {
        const routes = await recomputeApmBaselines();
        console.log(`APM route baselines updated: ${routes}`);
    } catch (err) {
        console.error('APM baseline recomputation error:', err);
    }
});

