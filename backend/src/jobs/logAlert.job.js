const cron = require('node-cron');
const { evaluateLogAlerts } = require('../services/logAlert.service');

async function runLogAlertJob() {
    try {
        return await evaluateLogAlerts();
    } catch (error) {
        console.error('Log alert job failed:', error.message);
        return null;
    }
}

cron.schedule('* * * * *', runLogAlertJob, { noOverlap: true });

module.exports = { runLogAlertJob };
