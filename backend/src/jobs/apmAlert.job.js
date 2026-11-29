const cron = require('node-cron');
const {
    evaluateApmRules,
    detectApmAnomalies
} = require('../services/apmAlerting.service');

// Evaluate APM alert rules every minute. A rule's `duration` counts
// consecutive evaluations, so duration 3 means about three minutes.
async function runApmAlertCheck() {
    try {
        const summary = await evaluateApmRules();

        if (summary.fired || summary.recovered || summary.errors) {
            console.log('APM alert evaluation:', summary);
        }
    } catch (err) {
        console.error('APM alert evaluation failed:', err);
    }

    try {
        const flagged = await detectApmAnomalies();

        if (flagged > 0) {
            console.log(`APM latency anomalies flagged: ${flagged}`);
        }
    } catch (err) {
        console.error('APM anomaly detection failed:', err);
    }
}

cron.schedule('* * * * *', runApmAlertCheck, { noOverlap: true });

module.exports = { runApmAlertCheck };

