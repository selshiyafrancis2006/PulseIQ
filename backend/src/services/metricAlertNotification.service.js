const db = require('../config/db');
const {
    HOST_METRIC_ALERT,
    HOST_METRIC_RECOVERED,
    HOST_METRIC_NO_DATA,
    HOST_METRIC_DATA_RESUMED,
    buildHostMetricEvent
} = require('./hostMetricEvents');
const {
    enqueueAlertNotification
} = require('./alertNotificationOutbox.service');

// Whether maintenance mutes an alert. A window with neither a monitor nor a
// host covers everything the user owns. Pass `hostId` for an alert about one
// host, so that host's own windows apply too. The alert itself is still saved,
// so history stays complete.
async function isUserMuted(userId, client = db, hostId = null) {
    const result = await client.query(
        `SELECT EXISTS (
             SELECT 1
             FROM maintenance_windows
             WHERE user_id = $1
               AND monitor_id IS NULL
               AND (host_id IS NULL OR host_id = $2::int)
               AND NOW() >= starts_at
               AND NOW() < ends_at
         ) AS muted`,
        [userId, hostId]
    );

    return result.rows[0]?.muted === true;
}

const EVENT_TYPES = {
    triggered: HOST_METRIC_ALERT,
    recovered: HOST_METRIC_RECOVERED,
    no_data: HOST_METRIC_NO_DATA,
    data_resumed: HOST_METRIC_DATA_RESUMED
};

// A change is one of: triggered, recovered, no_data, data_resumed.
function buildMetricEvent(change, hostName) {
    const isRecovery =
        change.kind === 'recovered' || change.kind === 'data_resumed';

    return buildHostMetricEvent({
        type: EVENT_TYPES[change.kind] || HOST_METRIC_ALERT,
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
        severity: isRecovery ? null : change.severity,
        escalated: change.escalated === true,
        reminder: change.reminder === true,
        firingSeconds: change.firingSeconds ?? null,
        noDataMinutes: change.noDataMinutes ?? null
    });
}

// Saves the notification for one alert change in the caller's transaction.
//
// A triggered alert that is muted by a maintenance window is saved as
// suppressed. Its recovery is then suppressed too, so nobody receives a
// "recovered" message for an alert they never heard about. The same holds
// for "no data" and "data resumed".
//
// `change.channelIds` is the rule's own routing: an array limits delivery to
// those channels, null means every active channel. A rule routed to selected
// channels that have since all been deleted has nobody to tell, so its
// messages are saved as suppressed.
//
// Returns `{ queued, triggerNotified }`. `triggerNotified` is what to store
// on the rule state for the next change.
async function queueMetricChange(
    client,
    change,
    { hostName, muted, triggerWasNotified }
) {
    const isRecovery =
        change.kind === 'recovered' || change.kind === 'data_resumed';
    let suppressedReason = null;

    if (isRecovery) {
        if (!triggerWasNotified) {
            suppressedReason = 'triggered alert was muted by a maintenance window';
        } else if (muted) {
            suppressedReason = 'muted by a maintenance window';
        }
    } else if (muted) {
        suppressedReason = 'muted by a maintenance window';
    }

    if (
        suppressedReason === null &&
        Array.isArray(change.channelIds) &&
        change.channelIds.length === 0
    ) {
        suppressedReason = 'the rule has no notification channels left';
    }

    const suffix = change.kind === 'no_data' || change.kind === 'data_resumed'
        ? ':nodata'
        : '';

    await enqueueAlertNotification(client, {
        userId: change.userId,
        groupKey: `host:${change.hostId}:rule:${change.ruleId}${suffix}`,
        event: buildMetricEvent(change, hostName),
        suppressedReason,
        channelIds: change.channelIds ?? null,
        alertId: change.alertId ?? null
    });

    return {
        queued: suppressedReason === null,
        triggerNotified: isRecovery ? true : suppressedReason === null
    };
}

module.exports = {
    queueMetricChange,
    buildMetricEvent,
    isUserMuted
};
