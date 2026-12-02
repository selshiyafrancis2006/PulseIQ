// Labels, units, severity and direction for anomaly rows. Host metrics come
// from config/metrics.js; route-level APM metrics are defined here.

const { METRIC_DEFINITIONS, METRIC_NAMES } = require('./metrics');

const APM_ANOMALY_METRIC = 'apm_p95_ms';

const APM_DEFINITIONS = Object.freeze({
    apm_p95_ms: Object.freeze({
        label: 'p95 latency',
        unit: 'ms'
    }),
    apm_error_rate: Object.freeze({
        label: 'Error rate',
        unit: '%'
    }),
    apm_throughput_drop: Object.freeze({
        label: 'Throughput',
        unit: 'req/5m'
    })
});

const APM_ANOMALY_METRIC_NAMES = Object.freeze(
    Object.keys(APM_DEFINITIONS)
);

const ANOMALY_METRIC_NAMES = Object.freeze([
    ...METRIC_NAMES,
    ...APM_ANOMALY_METRIC_NAMES
]);

const SEVERITIES = Object.freeze(['warning', 'critical']);
const SEVERITY_RANK = Object.freeze({ warning: 1, critical: 2 });

const severitySql = (column = 'severity') => `(${column})`;

function isKnownAnomalyMetric(name) {
    return ANOMALY_METRIC_NAMES.includes(name);
}

function describeAnomalyMetric(name) {
    if (APM_DEFINITIONS[name]) {
        return APM_DEFINITIONS[name];
    }

    const definition = METRIC_DEFINITIONS[name];

    if (!definition) {
        return { label: String(name).replace(/_/g, ' '), unit: '' };
    }

    return { label: definition.label, unit: definition.unit };
}

function directionFromValues(value, baselineMean) {
    return Number(value) >= Number(baselineMean) ? 'spike' : 'drop';
}

function serializeAnomaly(row) {
    const { label, unit } = describeAnomalyMetric(row.metric_name);

    return {
        id: row.id,
        host_id: row.host_id,
        host_name: row.host_name ?? null,
        metric_name: row.metric_name,
        metric_label: label,
        unit,
        value: Number(row.value),
        baseline_mean: Number(row.baseline_mean),
        baseline_stddev: Number(row.baseline_stddev),
        deviation_score: Number(row.deviation_score),
        severity: row.severity,
        direction: directionFromValues(row.value, row.baseline_mean),
        bucket_start: row.bucket_start ?? null,
        timestamp: row.timestamp,
        service_name: row.service_name ?? null,
        route: row.route ?? null,
        source: row.source ?? null,
        ended_at: row.ended_at ?? null,
        status: row.status ?? 'open',
        status_updated_at: row.status_updated_at ?? null
    };
}

module.exports = {
    APM_ANOMALY_METRIC,
    APM_ANOMALY_METRIC_NAMES,
    APM_DEFINITIONS,
    ANOMALY_METRIC_NAMES,
    SEVERITIES,
    SEVERITY_RANK,
    severitySql,
    isKnownAnomalyMetric,
    describeAnomalyMetric,
    directionFromValues,
    serializeAnomaly
};
