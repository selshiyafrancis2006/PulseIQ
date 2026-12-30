const cron = require('node-cron');
const { runExclusive } = require('../services/jobLock.service');
const { evaluateGroupAlerts } = require('../services/serviceGroupAlert.service');

async function runServiceGroupAlertJob() {
    try {
        return await evaluateGroupAlerts();
    } catch (error) {
        console.error('Service group alert job failed:', error.message);
        return null;
    }
}

cron.schedule(
    '* * * * *',
    () => runExclusive('service-group-alerts', runServiceGroupAlertJob, { periodMs: 60 * 1000 }),
    { noOverlap: true }
);

module.exports = { runServiceGroupAlertJob };
