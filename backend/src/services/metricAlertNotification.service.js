const db = require('../config/db');
const {
    HOST_METRIC_ALERT,
    HOST_METRIC_RECOVERED,
    buildHostMetricEvent
} = require('./hostMetricEvents');
const {
    enqueueAlertNotification
} = require('./alertNotificationOutbox.service');

// A maintenance window with no monitor (monitor_id IS NULL) covers everything
// the user owns, so it also mutes metric notifications. The alert itself is
// still saved, so history stays complete.
async function isUserMuted(userId, client = db) {
    const result = await client.query(
        `SELECT EXISTS (
             SELECT 1
             FROM maintenance_windows
             WHERE user_id = $1
               AND monitor_id IS NULL
               AND NOW() >= starts_at
               AND NOW() < ends_at
         ) AS muted`,
        [userId]
    );

    return result.rows[0]?.muted === true;
}

function buildMetricEvent(change, hostName) {
    const recovered = change.kind === 'recovered';

    return buildHostMetricEvent({
        type: recovered ? HOST_METRIC_RECOVERED : HOST_METRIC_ALERT,
        host: {
            id: change.hostId,
            name: hostName
        },
        rule: {
            metric_name: change.metricName,
            operator: change.operator,
            threshold: change.threshold
        },
        value: change.value,
        severity: recovered ? null : change.severity
    });
}

// Saves the notification for one alert change in the caller's transaction.
//
// A triggered alert that is muted by a maintenance window is saved as
// suppressed. Its recovery is then suppressed too, so nobody receives a
// "recovered" message for an alert they never heard about.
//
// Returns `{ queued, triggerNotified }`. `triggerNotified` is what to store
// on the rule state for the next change.
async function queueMetricChange(
    client,
    change,
    { hostName, muted, triggerWasNotified }
) {
    let suppressedReason = null;

    if (change.kind === 'recovered') {
        if (!triggerWasNotified) {
            suppressedReason = 'triggered alert was muted by a maintenance window';
        } else if (muted) {
            suppressedReason = 'muted by a maintenance window';
        }
    } else if (muted) {
        suppressedReason = 'muted by a maintenance window';
    }

    await enqueueAlertNotification(client, {
        userId: change.userId,
        groupKey: `host:${change.hostId}:rule:${change.ruleId}`,
        event: buildMetricEvent(change, hostName),
        suppressedReason
    });

    return {
        queued: suppressedReason === null,
        triggerNotified:
            change.kind === 'recovered' ? true : suppressedReason === null
    };
}

module.exports = {
    queueMetricChange,
    buildMetricEvent,
    isUserMuted
};
