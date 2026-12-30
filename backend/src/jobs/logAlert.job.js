const cron = require('node-cron');
const { runExclusive } = require('../services/jobLock.service');
const { evaluateLogAlerts } = require('../services/logAlert.service');

async function runLogAlertJob() {
    try {
        return await evaluateLogAlerts();
    } catch (error) {
        console.error('Log alert job failed:', error.message);
        return null;
    }
}

cron.schedule(
    '* * * * *',
    () => runExclusive('log-alerts', runLogAlertJob, { periodMs: 60 * 1000 }),
    { noOverlap: true }
);

module.exports = { runLogAlertJob };
