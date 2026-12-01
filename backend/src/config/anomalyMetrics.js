// Labels, units, severity and direction for anomaly rows. Host metrics come
// from config/metrics.js (METRIC_DEFINITIONS); route-level APM latency is the
// one metric that is not a host metric.

const { METRIC_DEFINITIONS, METRIC_NAMES } = require('./metrics');

const APM_ANOMALY_METRIC = 'apm_p95_ms';

const APM_DEFINITION = Object.freeze({
    label: 'p95 latency',
    unit: 'ms'
});

const ANOMALY_METRIC_NAMES = Object.freeze([...METRIC_NAMES, APM_ANOMALY_METRIC]);

// P1 persists configurable severity on each anomaly row.
// Only warning and critical are valid persisted values.
const SEVERITIES = Object.freeze(['warning', 'critical']);
const SEVERITY_RANK = Object.freeze({ warning: 1, critical: 2 });

// Use the persisted severity column in SQL filters and grouping.
const severitySql = (column = 'severity') => `(${column})`;

function isKnownAnomalyMetric(name) {
    return ANOMALY_METRIC_NAMES.includes(name);
}

function describeAnomalyMetric(name) {
    if (name === APM_ANOMALY_METRIC) {
        return { label: APM_DEFINITION.label, unit: APM_DEFINITION.unit };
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

// The shape the API returns for one anomalies row.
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
    ANOMALY_METRIC_NAMES,
    SEVERITIES,
    SEVERITY_RANK,
    severitySql,
    isKnownAnomalyMetric,
    describeAnomalyMetric,
    directionFromValues,
    serializeAnomaly
};
