const db = require('../config/db');
const {
    HEALTH_THRESHOLDS,
    classifyServiceHealth,
    fetchServices
} = require('./apm.service');
const {
    loadMonitorHistory,
    loadApmHistory,
    loadHostHistory
} = require('./serviceHealthHistory.service');
const { OFFLINE_THRESHOLD_SECONDS, statusSql } = require('../utils/hostStatus');
const {
    STATUS,
    isInMaintenance,
    monitorStatus,
    apmStatus,
    hostStatus,
    bucketStatus,
    percent,
    monitorReason,
    apmReason,
    hostReason
} = require('../utils/serviceHealthStatus');

// APM health is measured over the last hour.
const APM_RANGE_SECONDS = 60 * 60;

const MINUTE_MS = 60 * 1000;

// Timeline length and bucket size of each selectable range.
const RANGES = Object.freeze({
    '1h': { count: 12, bucketMs: 5 * MINUTE_MS },
    '24h': { count: 24, bucketMs: 60 * MINUTE_MS },
    '7d': { count: 28, bucketMs: 6 * 60 * MINUTE_MS }
});
const DEFAULT_RANGE = '24h';

// Every entry has the same fields; a figure a source does not have is null.
function entry(fields) {
    return {
        reason: null,
        maintenance_ends_at: null,
        response_time_ms: null,
        error_rate: null,
        last_seen_at: null,
        uptime_percent: null,
        timeline: [],
        ...fields
    };
}

// Windows that are open now or were during the history range.
async function fetchWindows(userId, range) {
    const result = await db.query(
        `SELECT monitor_id, host_id, starts_at, ends_at
         FROM maintenance_windows
         WHERE user_id = $1
           AND starts_at <= $3
           AND ends_at > $2`,
        [userId, range.start, range.end]
    );

    return result.rows;
}

const activeAt = (windows, at) =>
    windows.filter(w => w.starts_at <= at && w.ends_at > at);

// Maintenance fields for one target: a status that is in maintenance says so
// and carries the time the last covering window ends.
function maintenanceOf(windows, range, target) {
    const covering = activeAt(windows, range.end)
        .filter(w => isInMaintenance([w], target));

    return {
        active: covering.length > 0,
        fields: covering.length === 0 ? {} : {
            reason: 'In a maintenance window',
            maintenance_ends_at: new Date(
                Math.max(...covering.map(w => w.ends_at.getTime()))
            )
        }
    };
}

// The timeline and uptime percentage of one target. `buckets` maps a
// bucket index to { good, total }.
function history(windows, range, target, buckets = new Map()) {
    const covering = windows.filter(w => isInMaintenance([w], target));
    let good = 0;
    let total = 0;

    const timeline = Array.from({ length: range.count }, (_, index) => {
        const start = new Date(range.start.getTime() + index * range.bucketMs);
        const end = new Date(start.getTime() + range.bucketMs);
        const bucket = buckets.get(index);

        good += bucket?.good ?? 0;
        total += bucket?.total ?? 0;

        const planned = covering.some(w => w.starts_at < end && w.ends_at > start);
        let status = bucket?.status;

        if (!status) {
            status = bucketStatus(
                bucket?.good ?? 0,
                (bucket?.total ?? 0) - (bucket?.good ?? 0),
                planned
            );
        }

        return { start, status };
    });

    return { timeline, uptime_percent: percent(good, total) };
}

async function fetchMonitorEntries(userId, windows, range) {
    const [result, buckets] = await Promise.all([
        db.query(
            `SELECT
                 m.id,
                 m.name,
                 m.url,
                 m.monitor_type,
                 m.is_active,
                 m.interval_seconds,
                 COALESCE(mcs.confirmed_status, mr.status) AS status,
                 mr.response_time_ms,
                 mr.error_message,
                 mr.checked_at,
                 EXTRACT(EPOCH FROM (NOW() - mr.checked_at)) AS age_seconds
             FROM monitors m
             LEFT JOIN LATERAL (
                 SELECT status, response_time_ms, error_message, checked_at
                 FROM monitor_results
                 WHERE monitor_id = m.id
                 ORDER BY checked_at DESC, id DESC
                 LIMIT 1
             ) mr ON TRUE
             LEFT JOIN monitor_check_state mcs ON mcs.monitor_id = m.id
             WHERE m.user_id = $1
             ORDER BY m.name, m.id`,
            [userId]
        ),
        range.withHistory ? loadMonitorHistory(userId, range) : new Map()
    ]);

    return result.rows.map(row => {
        const target = { monitorId: row.id };
        const maintenance = maintenanceOf(windows, range, target);
        const facts = {
            isActive: row.is_active,
            // No result yet means no data, whatever state is saved.
            status: row.checked_at ? row.status : null,
            ageSeconds: row.age_seconds,
            intervalSeconds: row.interval_seconds,
            errorMessage: row.error_message
        };
        const status = monitorStatus(facts, maintenance.active);

        return entry({
            id: `monitor:${row.id}`,
            type: 'monitor',
            name: row.name,
            description: row.monitor_type === 'HEARTBEAT'
                ? 'Heartbeat monitor'
                : `${row.monitor_type} monitor - ${row.url}`,
            status,
            reason: monitorReason(status, facts),
            ...maintenance.fields,
            response_time_ms: row.response_time_ms,
            last_seen_at: row.checked_at,
            ...history(windows, range, target, buckets.get(row.id))
        });
    });
}

async function fetchHostEntries(userId, windows, range) {
    const [result, buckets] = await Promise.all([
        db.query(
            `SELECT
                 h.id,
                 h.name,
                 h.last_seen_at,
                 EXTRACT(EPOCH FROM (NOW() - h.last_seen_at)) AS age_seconds,
                 (${statusSql('h', 2)}) AS state
             FROM hosts h
             WHERE h.user_id = $1
             ORDER BY h.name, h.id`,
            [userId, OFFLINE_THRESHOLD_SECONDS]
        ),
        range.withHistory ? loadHostHistory(userId, range) : new Map()
    ]);

    return result.rows.map(row => {
        const target = { hostId: row.id };
        const maintenance = maintenanceOf(windows, range, target);
        const status = hostStatus(row.state, maintenance.active);

        return entry({
            id: `host:${row.id}`,
            type: 'host',
            name: row.name,
            description: 'Host agent',
            status,
            reason: hostReason(status, { ageSeconds: row.age_seconds }),
            ...maintenance.fields,
            last_seen_at: row.last_seen_at,
            ...history(windows, range, target, buckets.get(row.id))
        });
    });
}

// Every service that still has stored requests, so one that went quiet stays
// on the page instead of disappearing after an hour.
async function fetchKnownApmServices(userId) {
    const result = await db.query(
        `SELECT seen.host_id, h.name AS host_name, seen.service_name,
                MAX(seen.at) AS last_seen
         FROM (
             SELECT t.host_id, t.service_name, MAX(t.timestamp) AS at
             FROM traces t
             JOIN hosts own ON own.id = t.host_id AND own.user_id = $1
             GROUP BY t.host_id, t.service_name
             UNION ALL
             SELECT r.host_id, r.service_name, MAX(r.bucket_start) AS at
             FROM apm_rollups r
             JOIN hosts own ON own.id = r.host_id AND own.user_id = $1
             GROUP BY r.host_id, r.service_name
         ) seen
         JOIN hosts h ON h.id = seen.host_id
         GROUP BY seen.host_id, h.name, seen.service_name`,
        [userId]
    );

    return result.rows;
}

// response_time_ms is the p95 for APM services, and uptime_percent is the
// share of requests that did not fail with a 5xx.
async function fetchApmEntries(userId, windows, range) {
    const [known, recent, buckets] = await Promise.all([
        fetchKnownApmServices(userId),
        fetchServices(userId, { rangeSeconds: APM_RANGE_SECONDS }),
        range.withHistory ? loadApmHistory(userId, range) : new Map()
    ]);
    const key = service => `apm:${service.host_id}:${service.service_name}`;
    const current = new Map(recent.map(service => [key(service), service]));

    return known
        .map(service => {
            const id = key(service);
            const stats = current.get(id);
            const target = { hostId: service.host_id };
            const maintenance = maintenanceOf(windows, range, target);
            const classification = stats ? classifyServiceHealth(stats) : null;
            const status = apmStatus(classification, maintenance.active);
            let reason = null;

            if (!stats) {
                reason = 'No requests in the last hour';
            } else if (classification !== 'healthy') {
                reason = apmReason(classification, stats, HEALTH_THRESHOLDS);
            }

            return entry({
                id,
                type: 'apm',
                name: service.service_name,
                description: `Application service on ${service.host_name}`,
                status,
                reason,
                ...maintenance.fields,
                response_time_ms: stats?.p95_duration_ms ?? null,
                error_rate: stats?.error_rate ?? null,
                last_seen_at: stats?.last_seen ?? service.last_seen,
                ...history(windows, range, target, buckets.get(id))
            });
        })
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

function summarize(services) {
    const count = status => services.filter(s => s.status === status).length;

    return {
        total: services.length,
        healthy: count(STATUS.HEALTHY),
        degraded: count(STATUS.DEGRADED),
        down: count(STATUS.DOWN),
        no_data: count(STATUS.NO_DATA),
        maintenance: count(STATUS.MAINTENANCE)
    };
}

// Monitors, APM services and hosts belonging to one user.
// `withHistory: false` skips the timeline queries when only the current
// status is needed.
async function getServiceHealth(
    userId,
    { range: rangeName = DEFAULT_RANGE, withHistory = true } = {}
) {
    const { count, bucketMs } = RANGES[rangeName] || RANGES[DEFAULT_RANGE];
    // The database clock, so ages and history use the same "now".
    const clock = await db.query('SELECT NOW() AS now');
    const end = clock.rows[0].now;
    const range = {
        start: new Date(end.getTime() - count * bucketMs),
        end,
        count,
        bucketMs,
        withHistory
    };
    const windows = await fetchWindows(userId, range);

    const [monitors, apm, hosts] = await Promise.all([
        fetchMonitorEntries(userId, windows, range),
        fetchApmEntries(userId, windows, range),
        fetchHostEntries(userId, windows, range)
    ]);

    const services = [...monitors, ...apm, ...hosts];

    return { summary: summarize(services), services };
}

module.exports = {
    RANGES,
    summarize,
    getServiceHealth
};
