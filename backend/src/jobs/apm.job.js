const cron = require('node-cron');
const { runApmAlertCheck: runLegacyApmAlertCheck } = require('../services/apmAlert.service');
const {
    evaluateApmRules,
    detectApmAnomalies
} = require('../services/apmAlerting.service');

async function runApmAlertJob() {
    // Preserve Phase 3 APM alert evaluation.
    try {
        await runLegacyApmAlertCheck();
    } catch (err) {
        console.error('Legacy APM alert check failed:', err);
    }

    // Run Phase 4 rule evaluation.
    try {
        const summary = await evaluateApmRules();

        if (summary.fired || summary.recovered || summary.errors) {
            console.log('APM alert evaluation:', summary);
        }
    } catch (err) {
        console.error('APM alert evaluation failed:', err);
    }

    // Run Phase 4 anomaly detection.
    try {
        const flagged = await detectApmAnomalies();

        if (flagged > 0) {
            console.log(`APM latency anomalies flagged: ${flagged}`);
        }
    } catch (err) {
        console.error('APM anomaly detection failed:', err);
    }
}

// One APM evaluation schedule, every minute.
cron.schedule('* * * * *', runApmAlertJob, { noOverlap: true });

module.exports = { runApmAlertJob };
