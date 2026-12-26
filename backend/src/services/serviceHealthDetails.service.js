const pool = require("../config/db");
const { getServiceHealth } = require("./serviceHealth.service");

function parseServiceId(serviceId) {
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

async function getServiceHealthDetails(userId, serviceId) {
    const identity = parseServiceId(serviceId);
    if (!identity) return null;

    // Reuse the canonical status, reason, uptime and timeline calculations.
    const health = await getServiceHealth(userId);
    const service = health.services.find(item => item.id === serviceId);

    // The list itself is user-scoped. A missing entry is never disclosed.
    if (!service) return null;

    const details = {
        service,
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
