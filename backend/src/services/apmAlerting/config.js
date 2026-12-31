const db = require('../../config/db');
const { loadAnomalyConfig } = require('../../config/anomalyConfig');

const APM_METRICS = Object.freeze([
    'apm_p95_ms',
    'apm_error_rate',
    'apm_throughput_drop'
]);

const OPERATORS = Object.freeze(['>', '<', '>=', '<=']);

// A throughput drop is compared against the average of this many windows
// immediately before the current one.
const BASELINE_WINDOWS = 6;

// Route anomaly detection.
const ANOMALY_Z_THRESHOLD = Number(process.env.APM_ANOMALY_Z_THRESHOLD) || 3;

const ANOMALY_MIN_RATIO = Number(process.env.APM_ANOMALY_MIN_RATIO) || 1.5;

// z-score at or above which a route anomaly is stored as 'critical'.
// Still read so that existing .env files stay documented; it has no effect.
// eslint-disable-next-line no-unused-vars
const ANOMALY_COOLDOWN_MINUTES = Number(process.env.APM_ANOMALY_COOLDOWN_MINUTES) || 30;
const ANOMALY_CRITICAL_Z = Number(process.env.APM_ANOMALY_CRITICAL_Z) || 5;

// Days a status of expected / not_anomaly keeps holding back similar readings
// of the same route (the same setting as for host metrics).
const FEEDBACK_CONFIG = loadAnomalyConfig().feedback;

const FEEDBACK_LOOKBACK_DAYS = FEEDBACK_CONFIG.lookbackDays;

const FEEDBACK_TOLERANCE_FACTOR = FEEDBACK_CONFIG.toleranceFactor;

const ANOMALY_WINDOW_MINUTES = 5;

const ANOMALY_MIN_REQUESTS = 20;

const BASELINE_MIN_BUCKETS = 12;

// A route with no requests in the window counts as an outage only if it was
// busy just before: this many requests per window on average, seen in at least
// SILENT_MIN_ACTIVE_WINDOWS of the BASELINE_WINDOWS windows before it.
const SILENT_MIN_EXPECTED_REQUESTS = 10;

const SILENT_MIN_ACTIVE_WINDOWS = 4;

// How long a route must have had no requests before its open incident is
// closed. A throughput incident is the outage itself, so it stays open longer.
const SILENT_CLOSE_MINUTES = 60;

const SILENT_THROUGHPUT_CLOSE_MINUTES = 24 * 60;

const METRIC_LABELS = {
    apm_p95_ms: 'p95 latency',
    apm_error_rate: 'Error rate',
    apm_throughput_drop: 'Throughput drop'
};

const METRIC_UNITS = {
    apm_p95_ms: 'ms',
    apm_error_rate: '%',
    apm_throughput_drop: '%'
};

// traces.service_name only exists once the service model migration is in.
// Checked once and cached.
let serviceColumnPromise = null;

function hasServiceColumn() {
    if (!serviceColumnPromise) {
        serviceColumnPromise = db.query(
            `SELECT 1
             FROM information_schema.columns
             WHERE table_name = 'traces'
               AND column_name = 'service_name'
               AND table_schema = current_schema()`
        ).then((result) => result.rows.length > 0)
            .catch((error) => {
                serviceColumnPromise = null;
                throw error;
            });
    }

    return serviceColumnPromise;
}

function resetServiceColumnCache() {
    serviceColumnPromise = null;
}

function compare(value, operator, threshold) {
    switch (operator) {
        case '>': return value > threshold;
        case '<': return value < threshold;
        case '>=': return value >= threshold;
        case '<=': return value <= threshold;
        default: return false;
    }
}

function getApmSeverity(metricName, operator, threshold, value) {
    if (metricName === 'apm_throughput_drop') {
        return value >= 90 ? 'Critical' : 'Warning';
    }

    const upward = operator === '>' || operator === '>=';

    if (upward && threshold > 0 && value >= threshold * 2) {
        return 'Critical';
    }

    return 'Warning';
}

module.exports = {
    APM_METRICS,
    OPERATORS,
    BASELINE_WINDOWS,
    ANOMALY_Z_THRESHOLD,
    ANOMALY_MIN_RATIO,
    ANOMALY_CRITICAL_Z,
    FEEDBACK_LOOKBACK_DAYS,
    FEEDBACK_TOLERANCE_FACTOR,
    ANOMALY_WINDOW_MINUTES,
    ANOMALY_MIN_REQUESTS,
    BASELINE_MIN_BUCKETS,
    SILENT_MIN_EXPECTED_REQUESTS,
    SILENT_MIN_ACTIVE_WINDOWS,
    SILENT_CLOSE_MINUTES,
    SILENT_THROUGHPUT_CLOSE_MINUTES,
    METRIC_LABELS,
    METRIC_UNITS,
    hasServiceColumn,
    resetServiceColumnCache,
    compare,
    getApmSeverity
};
