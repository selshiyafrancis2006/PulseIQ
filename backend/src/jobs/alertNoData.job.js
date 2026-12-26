const cron = require('node-cron');
const { checkNoData } = require('../services/alertNoData.service');

// Looks for metrics that stopped arriving while their host stays online.
async function runAlertNoDataJob() {
    try {
        const summary = await checkNoData();

        if (
            summary.opened || summary.announced ||
            summary.resumed || summary.cleared
        ) {
            console.log('Alert no-data check:', summary);
        }

        return summary;
    } catch (error) {
        console.error('Alert no-data check failed:', error.message);
        return null;
    }
}

cron.schedule('* * * * *', runAlertNoDataJob, { noOverlap: true });

module.exports = { runAlertNoDataJob };
