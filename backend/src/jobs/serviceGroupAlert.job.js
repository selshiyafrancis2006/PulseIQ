const cron = require('node-cron');
const { evaluateGroupAlerts } = require('../services/serviceGroupAlert.service');

async function runServiceGroupAlertJob() {
    try {
        return await evaluateGroupAlerts();
    } catch (error) {
        console.error('Service group alert job failed:', error.message);
        return null;
    }
}

cron.schedule('* * * * *', runServiceGroupAlertJob, { noOverlap: true });

module.exports = { runServiceGroupAlertJob };
