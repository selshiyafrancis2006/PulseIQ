// Settings and scoring rules for host metric anomaly detection.
//
// Everything is read from environment variables with safe defaults, so a bad
// value (empty, negative, not a number) falls back instead of breaking
// detection. See docs/anomaly-detection.md for the full list.

const { METRIC_NAMES } = require('./metrics');

const DIRECTIONS = Object.freeze(['spike', 'drop', 'both']);

// Per-metric practical-significance rules.
//   direction    which way a deviation counts: spike (above normal),
//                drop (below normal) or both.
//   minAbsDelta  smallest |value - baseline mean| worth reporting, in the
//                metric's own unit (% for CPU, KB/s for network, ...).
//   minRatio     smallest value/mean (spike) or mean/value (drop) worth
//                reporting. 1 turns the ratio check off.
const DEFAULT_RULES = Object.freeze({
    cpu_usage:    { direction: 'spike', minAbsDelta: 10,  minRatio: 1.25 },
    memory_usage: { direction: 'spike', minAbsDelta: 5,   minRatio: 1.1 },
    disk_usage:   { direction: 'spike', minAbsDelta: 3,   minRatio: 1.05 },
    swap_usage:   { direction: 'spike', minAbsDelta: 5,   minRatio: 1.25 },
    load_avg:     { direction: 'spike', minAbsDelta: 0.5, minRatio: 1.5 },
    network_in:   { direction: 'both',  minAbsDelta: 100, minRatio: 1.5 },
    network_out:  { direction: 'both',  minAbsDelta: 100, minRatio: 1.5 }
});

// Used for a metric that has no entry above (a newly added metric).
const FALLBACK_RULE = Object.freeze({ direction: 'both', minAbsDelta: 0, minRatio: 1 });

// Smallest spread used when a metric has no minAbsDelta to derive one from.
const FALLBACK_MIN_STDDEV = 0.01;

const numberFromEnv = (env, key, fallback, { min = 0, integer = false } = {}) => {
    const raw = env[key];

    if (raw === undefined || raw === null || String(raw).trim() === '') {
        return fallback;
    }

    const parsed = Number(raw);

    if (!Number.isFinite(parsed) || parsed < min || (integer && !Number.isInteger(parsed))) {
        return fallback;
    }

    return parsed;
};

const directionFromEnv = (env, key, fallback) => {
    const raw = String(env[key] || '').trim().toLowerCase();
    return DIRECTIONS.includes(raw) ? raw : fallback;
};

const loadAnomalyConfig = (env = process.env) => {
    // A threshold of 0 would flag everything, so thresholds must be > 0.
    const zThreshold = numberFromEnv(env, 'ANOMALY_Z_THRESHOLD', 3, { min: Number.EPSILON });
    const criticalRaw = numberFromEnv(env, 'ANOMALY_CRITICAL_Z_THRESHOLD', 5, { min: Number.EPSILON });

    const rules = {};

    for (const metricName of METRIC_NAMES) {
        const defaults = DEFAULT_RULES[metricName] || FALLBACK_RULE;
        const prefix = `ANOMALY_${metricName.toUpperCase()}`;

        rules[metricName] = {
            direction: directionFromEnv(env, `${prefix}_DIRECTION`, defaults.direction),
            minAbsDelta: numberFromEnv(env, `${prefix}_MIN_DELTA`, defaults.minAbsDelta),
            minRatio: numberFromEnv(env, `${prefix}_MIN_RATIO`, defaults.minRatio, { min: 1 }),
            zThreshold: numberFromEnv(env, `${prefix}_Z_THRESHOLD`, null, { min: Number.EPSILON })
        };
    }

    return {
        zThreshold,
        // Critical can never be below the warning threshold.
        criticalZThreshold: Math.max(criticalRaw, zThreshold),

        // A host/metric is "warming up" until its overall baseline rests on
        // at least this many hourly samples. Nothing is reported meanwhile.
        warmupSamples: numberFromEnv(env, 'ANOMALY_WARMUP_SAMPLES', 24, { min: 12, integer: true }),

        // Anomalous hours that are at most this many hours apart belong to
        // one incident (one row) instead of one row per hour.
        incidentGapHours: numberFromEnv(env, 'ANOMALY_INCIDENT_GAP_HOURS', 3, { min: 0, integer: true }),

        feedback: {
            // How long a status of expected / not_anomaly keeps holding back
            // similar readings of the same series. See anomalyFeedback.js.
            lookbackDays: numberFromEnv(env, 'ANOMALY_FEEDBACK_LOOKBACK_DAYS', 14, { min: 1, integer: true }),
            // A reading is held back while its deviation is at most this many
            // times the deviation that was marked, so a slightly noisier
            // repeat does not alert again.
            toleranceFactor: numberFromEnv(env, 'ANOMALY_FEEDBACK_TOLERANCE_FACTOR', 1.25, { min: 1 })
        },

        seasonality: {
            overall: {
                lookbackDays: 7,
                minSamples: 12
            },
            hour_of_day: {
                lookbackDays: numberFromEnv(env, 'ANOMALY_DAILY_LOOKBACK_DAYS', 7, { min: 2, integer: true }),
                // Samples needed in one hour-of-day slot (one per day).
                minSamples: numberFromEnv(env, 'ANOMALY_DAILY_MIN_SAMPLES', 5, { min: 3, integer: true })
            },
            hour_of_week: {
                lookbackDays: numberFromEnv(env, 'ANOMALY_WEEKLY_LOOKBACK_DAYS', 28, { min: 14, integer: true }),
                // Samples needed in one hour-of-week slot (one per week).
                minSamples: numberFromEnv(env, 'ANOMALY_WEEKLY_MIN_SAMPLES', 3, { min: 2, integer: true })
            }
        },

        fast: {
            enabled: String(env.ANOMALY_FAST_PATH_ENABLED ?? 'true').trim().toLowerCase() !== 'false',
            // 5-minute buckets in a row that must all deviate.
            consecutiveBuckets: numberFromEnv(env, 'ANOMALY_FAST_CONSECUTIVE_BUCKETS', 3, { min: 2, integer: true }),
            // Baselines come from hourly averages, which are smoother than
            // 5-minute averages, so the fast path asks for a bigger z-score.
            zThreshold: Math.max(
                numberFromEnv(env, 'ANOMALY_FAST_Z_THRESHOLD', 4, { min: Number.EPSILON }),
                zThreshold
            ),
            // A 5-minute bucket built from fewer raw samples is ignored.
            minSamples: numberFromEnv(env, 'ANOMALY_FAST_MIN_SAMPLES', 3, { min: 1, integer: true })
        },

        rules
    };
};

const getRule = (config, metricName) =>
    config.rules[metricName] || { ...FALLBACK_RULE, zThreshold: null };

// Decides whether one reading is an anomaly. Pure: no database access.
//
// Returns { anomalous, zScore, direction, severity, reason }.
// `reason` says which check stopped a deviation that was otherwise large
// enough in z-score terms: 'direction', 'min_delta', 'min_ratio' or
// 'feedback' (a "guard"), or 'z_score' when the z-score itself was too small.
//
// options.tolerance is { spike, drop }: the largest deviation, per direction,
// that the user already marked as expected or not an anomaly. A deviation
// that is no larger is held back with reason 'feedback'.
const evaluateDeviation = ({ value, mean, stddev }, rule, config, options = {}) => {
    if (![value, mean, stddev].every(Number.isFinite)) {
        return { anomalous: false, zScore: 0, direction: null, severity: null, reason: 'invalid' };
    }

    const zThreshold = options.zThreshold ?? rule.zThreshold ?? config.zThreshold;

    // A flat baseline (stddev ~ 0) would make any change an infinite z-score.
    // The spread is floored at the point where the minimum absolute delta
    // equals the z threshold, so the floor scales with the metric's unit.
    const minStddev = rule.minAbsDelta > 0
        ? rule.minAbsDelta / zThreshold
        : FALLBACK_MIN_STDDEV;

    const delta = value - mean;
    const zScore = delta / Math.max(stddev, minStddev);
    const direction = delta >= 0 ? 'spike' : 'drop';
    const result = { anomalous: false, zScore, direction, severity: null, reason: null };

    if (Math.abs(zScore) <= zThreshold) {
        result.reason = 'z_score';
        return result;
    }

    if (rule.direction !== 'both' && rule.direction !== direction) {
        result.reason = 'direction';
        return result;
    }

    if (Math.abs(delta) < rule.minAbsDelta) {
        result.reason = 'min_delta';
        return result;
    }

    let ratio;

    if (direction === 'spike') {
        ratio = mean > 0 ? value / mean : Infinity;
    } else {
        ratio = value > 0 && mean > 0 ? mean / value : Infinity;
    }

    if (ratio < rule.minRatio) {
        result.reason = 'min_ratio';
        return result;
    }

    const tolerance = options.tolerance?.[direction];

    if (Number.isFinite(tolerance) && Math.abs(delta) <= tolerance) {
        result.reason = 'feedback';
        return result;
    }

    result.anomalous = true;
    result.severity = Math.abs(zScore) >= config.criticalZThreshold ? 'critical' : 'warning';

    return result;
};

module.exports = {
    DIRECTIONS,
    DEFAULT_RULES,
    loadAnomalyConfig,
    getRule,
    evaluateDeviation
};
