// The one status model of the Service Health page. Each source keeps its own
// rules; these functions only translate their answers into the shared words.

const STATUS = Object.freeze({
    HEALTHY: 'Healthy',
    DEGRADED: 'Degraded',
    DOWN: 'Down',
    NO_DATA: 'No data',
    MAINTENANCE: 'Maintenance'
});

// A monitor with no check for this many intervals is stale, the same limit
// the uptime coverage calculation uses.
const STALE_INTERVALS = 3;

const APM_STATUS = {
    healthy: STATUS.HEALTHY,
    degraded: STATUS.DEGRADED,
    critical: STATUS.DOWN
};

const HOST_STATUS = {
    online: STATUS.HEALTHY,
    offline: STATUS.DOWN,
    pending: STATUS.NO_DATA
};

// `windows` are the user's maintenance windows that are open right now. A
// window with neither a monitor nor a host covers everything.
function isInMaintenance(windows, { monitorId = null, hostId = null } = {}) {
    return windows.some(window => {
        if (window.monitor_id === null && window.host_id === null) return true;

        return (monitorId !== null && window.monitor_id === monitorId) ||
            (hostId !== null && window.host_id === hostId);
    });
}

// `status` is the confirmed state (after the failure threshold), or the latest
// result when none is saved. `ageSeconds` is the time since the last check.
function monitorStatus(
    { isActive, status, ageSeconds, intervalSeconds },
    inMaintenance
) {
    if (inMaintenance) return STATUS.MAINTENANCE;
    if (!isActive || !status || ageSeconds === null) return STATUS.NO_DATA;

    if (Number(ageSeconds) > Number(intervalSeconds) * STALE_INTERVALS) {
        return STATUS.NO_DATA;
    }

    return status === 'DOWN' ? STATUS.DOWN : STATUS.HEALTHY;
}

// `classification` is the answer of classifyServiceHealth.
function apmStatus(classification, inMaintenance) {
    if (inMaintenance) return STATUS.MAINTENANCE;

    return APM_STATUS[classification] || STATUS.NO_DATA;
}

// `hostState` is the answer of the shared host status SQL.
function hostStatus(hostState, inMaintenance) {
    if (inMaintenance) return STATUS.MAINTENANCE;

    return HOST_STATUS[hostState] || STATUS.NO_DATA;
}

// One hour of a timeline from how much of it was good and bad. With neither,
// the hour is a gap: planned if a maintenance window touched it.
function bucketStatus(good, bad, hadMaintenance) {
    if (good > 0 && bad > 0) return STATUS.DEGRADED;
    if (bad > 0) return STATUS.DOWN;
    if (good > 0) return STATUS.HEALTHY;

    return hadMaintenance ? STATUS.MAINTENANCE : STATUS.NO_DATA;
}

// Share of good out of everything counted, or null when nothing was.
function percent(good, total) {
    return total > 0 ? Number((100 * good / total).toFixed(2)) : null;
}

const number = value =>
    Number(value).toLocaleString('en-US', { maximumFractionDigits: 2 });

function duration(seconds) {
    const value = Math.max(0, Math.floor(Number(seconds)));

    if (value < 60) return `${value}s`;
    if (value < 3600) return `${Math.floor(value / 60)} min`;
    if (value < 86400) return `${Math.floor(value / 3600)} h`;

    return `${Math.floor(value / 86400)} d`;
}

// Why a monitor has its status; null when it is healthy.
function monitorReason(status, { isActive, ageSeconds, intervalSeconds, errorMessage }) {
    if (status === STATUS.DOWN) return errorMessage || 'The latest checks failed';
    if (status !== STATUS.NO_DATA) return null;
    if (!isActive) return 'Monitor is paused';
    if (ageSeconds === null) return 'No checks yet';

    return `Last check was ${duration(ageSeconds)} ago ` +
        `(expected every ${duration(intervalSeconds)})`;
}

// Names the figures that crossed the limits classifyServiceHealth uses.
// "critical" includes the limit itself, "degraded" does not.
function apmReason(classification, { error_rate: rate, p95_duration_ms: p95 }, thresholds) {
    const limits = thresholds[classification];

    if (!limits) return null;

    const inclusive = classification === 'critical';
    const sign = inclusive ? '\u2265' : '>';
    const crossed = (value, limit) => value !== null && value !== undefined &&
        (inclusive ? value >= limit : value > limit);
    const parts = [];

    if (crossed(rate, limits.errorRate)) {
        parts.push(`error rate ${number(rate)}% ${sign} ${number(limits.errorRate)}%`);
    }
    if (crossed(p95, limits.p95Ms)) {
        parts.push(`p95 ${number(p95)} ms ${sign} ${number(limits.p95Ms)} ms`);
    }

    return parts.join(', ') || null;
}

function hostReason(status, { ageSeconds }) {
    if (status === STATUS.DOWN) return `No heartbeat for ${duration(ageSeconds)}`;
    if (status === STATUS.NO_DATA) return 'The agent has never reported';

    return null;
}

module.exports = {
    bucketStatus,
    percent,
    monitorReason,
    apmReason,
    hostReason,
    STATUS,
    STALE_INTERVALS,
    isInMaintenance,
    monitorStatus,
    apmStatus,
    hostStatus
};
