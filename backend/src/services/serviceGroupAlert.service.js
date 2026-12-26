// Notifies when a user-defined service changes between Healthy, Degraded and
// Down. A change must be seen on two runs in a row. "No data" and
// "Maintenance" never notify and do not replace the last announced status.
const db = require('../config/db');
const { HEALTH_THRESHOLDS } = require('./apm.service');
const { getGroups } = require('./serviceHealthGroups.service');
const { isUserMuted } = require('./metricAlertNotification.service');
const {
    enqueueAlertNotification,
    processAlertNotificationOutbox
} = require('./alertNotificationOutbox.service');
const { buildServiceGroupEvent } = require('./serviceGroupEvents');

const ALERTABLE = ['Healthy', 'Degraded', 'Down'];
const PROBLEMS = ['Degraded', 'Down'];

// A change needs two runs. Leaving Healthy, any two problem results in a row
// count, so a service flipping between Degraded and Down is still announced.
function isConfirmed(announced, pending, current) {
    if (pending === current) return true;

    return announced === 'Healthy' &&
        PROBLEMS.includes(pending) &&
        PROBLEMS.includes(current);
}

// The list id of a member, also when it has no health entry.
function memberId({ type, monitor_id: monitorId, host_id: hostId, service_name: name }) {
    if (type === 'monitor') return `monitor:${monitorId}`;
    if (type === 'host') return `host:${hostId}`;

    return `apm:${hostId}:${name}`;
}

// A member that caused the problem and has since gone quiet has not recovered.
// A paused monitor was silenced on purpose, so it does not hold recovery back.
function causeIsSilent(members, causes) {
    return members.some(member =>
        causes.includes(memberId(member)) &&
        // No entry at all means there is nothing left to judge it by.
        (!member.service || (
            member.service.status === 'No data' &&
            member.service.reason !== 'Monitor is paused'
        ))
    );
}

// The APM alert metrics matching the figures that made a member unhealthy.
function failingApmMetrics({ error_rate: errorRate, response_time_ms: p95 }) {
    const rate = Number(errorRate ?? 0);
    const latency = Number(p95 ?? 0);

    return [
        rate > HEALTH_THRESHOLDS.degraded.errorRate && 'apm_error_rate',
        latency > HEALTH_THRESHOLDS.degraded.p95Ms && 'apm_p95_ms'
    ].filter(Boolean);
}

// Whether the member's own alerting has already told the user about it.
async function hasOwnAlert(client, member) {
    let query;

    if (member.type === 'monitor') {
        query = [
            `SELECT 1 FROM monitor_alert_state
             WHERE monitor_id = $1 AND notified_status = 'DOWN'`,
            [member.monitor_id]
        ];
    } else if (member.type === 'host') {
        query = [
            `SELECT 1 FROM alerts o
             WHERE o.host_id = $1
               AND o.metric_name = 'host_offline'
               AND o.resolved_at IS NULL
               AND NOT EXISTS (
                   SELECT 1 FROM alerts r
                   WHERE r.host_id = o.host_id
                     AND r.metric_name = 'host_recovered'
                     AND r.timestamp > o.timestamp
               )
             LIMIT 1`,
            [member.host_id]
        ];
    } else {
        // Every failing figure needs its own open alert for this whole
        // service. A route alert or a host-wide one does not describe it.
        const metrics = failingApmMetrics(member.service);

        if (!metrics.length) return false;

        const open = await client.query(
            `SELECT COUNT(DISTINCT metric_name)::int AS covered
             FROM alerts
             WHERE host_id = $1
               AND service_name = $2
               AND route IS NULL
               AND metric_name = ANY($3::text[])
               AND resolved_at IS NULL`,
            [member.host_id, member.service_name, metrics]
        );

        return open.rows[0].covered === metrics.length;
    }

    const result = await client.query(...query);

    return result.rows.length > 0;
}

async function suppressionReason(client, userId, causes) {
    if (await isUserMuted(userId, client)) return 'muted by a maintenance window';

    for (const member of causes) {
        if (!await hasOwnAlert(client, member)) return null;
    }

    return causes.length ? 'already covered by the members\' own alerts' : null;
}

async function evaluateGroup(userId, group) {
    const client = await db.connect();

    try {
        await client.query('BEGIN');
        await client.query(
            `INSERT INTO service_group_alert_state (group_id)
             VALUES ($1) ON CONFLICT (group_id) DO NOTHING`,
            [group.id]
        );
        const { rows: [state] } = await client.query(
            `SELECT announced_status, pending_status, notified, causes
             FROM service_group_alert_state
             WHERE group_id = $1
             FOR UPDATE`,
            [group.id]
        );

        let { announced_status: announced, notified } = state;
        let pending = null;
        let queued = false;

        // Persist stable member identifiers, not transient service IDs.
        const failing = group.members
            .filter(m => PROBLEMS.includes(m.service?.status))
            .map(memberId);

        if (
            !ALERTABLE.includes(group.status) ||
            group.status === announced ||
            (group.status === 'Healthy' &&
                causeIsSilent(group.members, state.causes))
        ) {
            // Nothing to announce.
        } else if (!isConfirmed(announced, state.pending_status, group.status)) {
            pending = group.status;
        } else {
            const causes = group.status === 'Healthy'
                ? []
                : group.members.filter(m => m.service?.status === group.status);
            let reason;

            if (group.status === 'Healthy') {
                reason = !notified
                    ? 'the problem was not announced'
                    : await isUserMuted(userId, client)
                        ? 'muted by a maintenance window'
                        : null;
            } else {
                reason = await suppressionReason(client, userId, causes);
            }

            await enqueueAlertNotification(client, {
                userId,
                groupKey: `service-group:${group.id}`,
                event: buildServiceGroupEvent(
                    group,
                    causes.map(m => m.service.name)
                ),
                suppressedReason: reason
            });

            queued = reason === null;
            announced = group.status;
            notified = group.status !== 'Healthy' && (notified || queued);
        }

        // Remember every member that failed until the recovery is announced.
        const remembered = announced === 'Healthy'
            ? []
            : [...new Set([...state.causes, ...failing])];

        await client.query(
            `UPDATE service_group_alert_state
             SET announced_status = $2, pending_status = $3,
                 notified = $4, causes = $5, updated_at = NOW()
             WHERE group_id = $1`,
            [group.id, announced, pending, notified, remembered]
        );
        await client.query('COMMIT');

        return queued;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

async function evaluateGroupAlerts() {
    const { rows } = await db.query('SELECT DISTINCT user_id FROM service_groups');
    let queued = 0;

    for (const { user_id: userId } of rows) {
        try {
            const groups = await getGroups(userId, null, { withHistory: false });

            for (const group of groups) {
                if (await evaluateGroup(userId, group)) queued += 1;
            }
        } catch (error) {
            console.error(`Service group alerts failed for user ${userId}:`, error.message);
        }
    }

    if (queued) await processAlertNotificationOutbox();

    return { queued };
}

module.exports = { evaluateGroupAlerts };