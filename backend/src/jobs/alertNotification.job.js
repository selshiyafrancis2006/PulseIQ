const cron = require('node-cron');
const {
    processAlertNotificationOutbox
} = require('../services/alertNotificationOutbox.service');

// Retries alert notifications that failed, and picks up anything left over
// from before a restart. The first delivery attempt already happens right
// after the alert is saved; this job is the safety net behind it.
async function runAlertNotificationJob() {
    const summary = await processAlertNotificationOutbox();

    if (summary.sent || summary.retry || summary.failed) {
        console.log('Alert notification outbox:', summary);
    }

    return summary;
}

cron.schedule('* * * * *', runAlertNotificationJob, { noOverlap: true });

// Anything left over from before this process started is delivered now
// instead of waiting for the first minute tick.
void runAlertNotificationJob();

module.exports = { runAlertNotificationJob };
