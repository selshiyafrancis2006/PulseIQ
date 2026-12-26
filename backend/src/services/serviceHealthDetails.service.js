const pool = require("../config/db");
const { getOverview } = require("./serviceHealthGroups.service");

function parseServiceId(serviceId) {
    const group = /^group:(\d+)$/.exec(serviceId);
    if (group) return { type: "group", id: Number(group[1]) };

    let match = /^monitor:(\d+)$/.exec(serviceId);
    if (match) return { type: "monitor", id: Number(match[1]) };

    match = /^host:(\d+)$/.exec(serviceId);
    if (match) return { type: "host", id: Number(match[1]) };

    match = /^apm:(\d+):(.+)$/.exec(serviceId);
    if (match) {
        return {
            type: "apm",
            hostId: Number(match[1]),
            serviceName: match[2]
        };
    }

    return null;
}

// Newest first, without the repeats a host and its APM member would give.
function mergeRecent(lists) {
    const unique = new Map(lists.flat().map(item => [item.id, item]));
    const time = item => new Date(item.created_at || item.timestamp).getTime();

    return [...unique.values()].sort((a, b) => time(b) - time(a)).slice(0, 20);
}

async function getServiceHealthDetails(userId, serviceId, options = {}) {
    const identity = parseServiceId(serviceId);
    if (!identity) return null;

    // Reuse the canonical status, reason, uptime and timeline calculations.
    const health = await getOverview(userId, options);
    const service = health.services.find(item => item.id === serviceId);

    // The list itself is user-scoped. A missing entry is never disclosed.
    if (!service) return null;

    if (identity.type !== "group") {
        return { service, ...await loadActivity(userId, identity) };
    }

    const group = health.groups.find(
        item => Number(item.id) === identity.id
    );

    if (!group) return null;

    const members = group.members
        .map(member => member.service)
        .filter(Boolean);
    const activity = [];

    // One at a time, so a large group cannot use up the connection pool.
    for (const member of members) {
        activity.push(await loadActivity(userId, parseServiceId(member.id)));
    }

    return {
        service,
        members,
        recent_events: mergeRecent(activity.map(a => a.recent_events)),
        recent_alerts: mergeRecent(activity.map(a => a.recent_alerts)),
        anomalies: mergeRecent(activity.map(a => a.anomalies)),
        links: {}
    };
}

// Recent events, alerts, anomalies and page links of one resource.
async function loadActivity(userId, identity) {
    const details = {
        recent_events: [],
        recent_alerts: [],
        anomalies: [],
        links: {}
    };

    if (identity.type === "monitor") {
        const result = await pool.query(
            `SELECT me.id, me.type, me.message, me.response_time_ms,
                    me.created_at, me.acknowledged_at, me.acknowledged_by
             FROM monitor_events me
             JOIN monitors m ON m.id = me.monitor_id
             WHERE me.monitor_id = $1
               AND m.user_id = $2
             ORDER BY me.created_at DESC, me.id DESC
             LIMIT 20`,
            [identity.id, userId]
        );

        details.recent_events = result.rows;
        details.links.monitor = `/uptime/${identity.id}`;
        return details;
    }

    const hostId = identity.type === "host"
        ? identity.id
        : identity.hostId;

    const alertValues = identity.type === "apm"
        ? [userId, hostId, identity.serviceName]
        : [userId, hostId];

    const serviceCondition = identity.type === "apm"
        ? "AND a.service_name = $3"
        : "";

    const alerts = await pool.query(
        `SELECT a.id, a.metric_name, a.metric_value, a.average_value,
                a.severity, a.kind, a.timestamp, a.acknowledged_at,
                a.acknowledged_by, a.service_name, a.route, a.resolved_at,
                h.name AS host_name
         FROM alerts a
         JOIN hosts h ON h.id = a.host_id
         WHERE h.user_id = $1
           AND h.id = $2
           ${serviceCondition}
         ORDER BY a.timestamp DESC, a.id DESC
         LIMIT 20`,
        alertValues
    );

    details.recent_alerts = alerts.rows;

    const anomalyValues = identity.type === "apm"
        ? [hostId, identity.serviceName]
        : [hostId];

    const anomalyCondition = identity.type === "apm"
        ? "AND service_name = $2"
        : "";

    const anomalies = await pool.query(
        `SELECT id, host_id, metric_name, value, baseline_mean,
                baseline_stddev, deviation_score, severity, source,
                bucket_start, ended_at, timestamp, service_name, route,
                status, status_updated_at, status_updated_by, notified_at
         FROM anomalies
         WHERE host_id = $1
           ${anomalyCondition}
         ORDER BY timestamp DESC, id DESC
         LIMIT 20`,
        anomalyValues
    );

    details.anomalies = anomalies.rows;
    details.links.host = `/hosts/${hostId}`;

    if (identity.type === "apm") {
        const query = new URLSearchParams({
            host: String(hostId),
            service: identity.serviceName
        });
        details.links.apm = `/apm?${query.toString()}`;
    }

    return details;
}

module.exports = {
    parseServiceId,
    getServiceHealthDetails
};
