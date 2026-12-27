const db = require('../config/db');
const {
    enqueueAlertNotification,
    processAlertNotificationOutbox
} = require('./alertNotificationOutbox.service');

// Saves the state change and its message together: both or neither.
async function inTransaction(work) {
    const client = await db.connect();

    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

// `stream` keeps messages in order within one kind of alert, so a recovery
// never overtakes its outage and a failing escalation never holds it back.
// `channelIds` limits delivery to those channels, and
// `bypassMonitorRouting` ignores the monitor's own channel selection.
function queueMonitorNotification(client, monitor, event, {
    stream,
    channelIds = null,
    bypassMonitorRouting = false
}) {
    return enqueueAlertNotification(client, {
        userId: monitor.user_id,
        groupKey: `monitor:${monitor.id}:${stream}`,
        event: bypassMonitorRouting
            ? { ...event, bypassMonitorRouting: true }
            : event,
        channelIds
    });
}

// Sends what was just queued without making the check wait. Failures are
// retried by jobs/alertNotification.job.js.
function deliverNow() {
    void processAlertNotificationOutbox();
}

module.exports = { inTransaction, queueMonitorNotification, deliverNow };
