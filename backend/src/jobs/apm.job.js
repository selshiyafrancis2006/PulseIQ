const cron = require('node-cron');
const { runExclusive } = require('../services/jobLock.service');
const {
    evaluateApmRules,
    detectApmAnomalies
} = require('../services/apmAlerting.service');
const { dispatchAnomalyNotifications } = require('../services/anomalyNotification.service');

async function runApmAlertJob() {
    // Rule evaluation: scoped rules, recovery, maintenance muting.
    try {
        const summary = await evaluateApmRules();

        if (summary.fired || summary.recovered || summary.errors) {
            console.log('APM alert evaluation:', summary);
        }
    } catch (err) {
        console.error('APM alert evaluation failed:', err);
    }

    // Route-level latency anomaly detection.
    try {
        const flagged = await detectApmAnomalies();

        if (flagged > 0) {
            console.log(`APM latency anomalies flagged: ${flagged}`);
        }
    } catch (err) {
        console.error('APM anomaly detection failed:', err);
    }

    try {
        await dispatchAnomalyNotifications();
    } catch (err) {
        console.error('APM anomaly notification dispatch failed:', err);
    }
}

// The only APM evaluation schedule: every minute.
cron.schedule(
    '* * * * *',
    () => runExclusive('apm-alerts', runApmAlertJob, { periodMs: 60 * 1000 }),
    { noOverlap: true }
);

module.exports = { runApmAlertJob };