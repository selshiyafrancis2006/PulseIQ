const { METRIC_NAMES } = require('../src/config/metrics');
const {
    loadAnomalyConfig,
    getRule,
    evaluateDeviation
} = require('../src/config/anomalyConfig');

const config = loadAnomalyConfig({});

const evaluate = (metricName, sample, options) =>
    evaluateDeviation(sample, getRule(config, metricName), config, options);

describe('loadAnomalyConfig', () => {
    test('has a rule for every known metric', () => {
        for (const metricName of METRIC_NAMES) {
            expect(config.rules[metricName]).toBeDefined();
        }
    });

    test('uses the documented defaults', () => {
        expect(config.zThreshold).toBe(3);
        expect(config.criticalZThreshold).toBe(5);
        expect(config.warmupSamples).toBe(24);
        expect(config.incidentGapHours).toBe(3);
        expect(config.fast.consecutiveBuckets).toBe(3);
        expect(config.fast.zThreshold).toBe(4);
        expect(config.feedback.lookbackDays).toBe(14);
        expect(config.feedback.toleranceFactor).toBe(1.25);
        expect(config.rules.cpu_usage.direction).toBe('spike');
        expect(config.rules.network_in.direction).toBe('both');
    });

    test('reads thresholds and per-metric rules from the environment', () => {
        const custom = loadAnomalyConfig({
            ANOMALY_Z_THRESHOLD: '2.5',
            ANOMALY_CRITICAL_Z_THRESHOLD: '6',
            ANOMALY_CPU_USAGE_DIRECTION: 'both',
            ANOMALY_CPU_USAGE_MIN_DELTA: '20',
            ANOMALY_CPU_USAGE_MIN_RATIO: '2',
            ANOMALY_NETWORK_IN_Z_THRESHOLD: '4'
        });

        expect(custom.zThreshold).toBe(2.5);
        expect(custom.criticalZThreshold).toBe(6);
        expect(custom.rules.cpu_usage).toMatchObject({
            direction: 'both',
            minAbsDelta: 20,
            minRatio: 2
        });
        expect(custom.rules.network_in.zThreshold).toBe(4);
    });

    test('falls back to defaults for invalid values', () => {
        const custom = loadAnomalyConfig({
            ANOMALY_Z_THRESHOLD: '-1',
            ANOMALY_CRITICAL_Z_THRESHOLD: 'abc',
            ANOMALY_WARMUP_SAMPLES: '3',
            ANOMALY_CPU_USAGE_DIRECTION: 'sideways',
            ANOMALY_CPU_USAGE_MIN_RATIO: '0.5',
            ANOMALY_INCIDENT_GAP_HOURS: '1.5'
        });

        expect(custom.zThreshold).toBe(3);
        expect(custom.criticalZThreshold).toBe(5);
        expect(custom.warmupSamples).toBe(24);
        expect(custom.rules.cpu_usage.direction).toBe('spike');
        expect(custom.rules.cpu_usage.minRatio).toBe(1.25);
        expect(custom.incidentGapHours).toBe(3);
    });

    test('never lets the critical threshold sit below the warning threshold', () => {
        const custom = loadAnomalyConfig({
            ANOMALY_Z_THRESHOLD: '4',
            ANOMALY_CRITICAL_Z_THRESHOLD: '2'
        });

        expect(custom.criticalZThreshold).toBe(4);
    });

    test('the fast path never uses a lower z threshold than the hourly path', () => {
        const custom = loadAnomalyConfig({
            ANOMALY_Z_THRESHOLD: '6',
            ANOMALY_FAST_Z_THRESHOLD: '4'
        });

        expect(custom.fast.zThreshold).toBe(6);
    });

    test('feedback settings fall back to defaults when invalid', () => {
        expect(loadAnomalyConfig({ ANOMALY_FEEDBACK_LOOKBACK_DAYS: '3' }).feedback.lookbackDays).toBe(3);
        expect(loadAnomalyConfig({ ANOMALY_FEEDBACK_LOOKBACK_DAYS: '0' }).feedback.lookbackDays).toBe(14);
        expect(loadAnomalyConfig({ ANOMALY_FEEDBACK_LOOKBACK_DAYS: '1.5' }).feedback.lookbackDays).toBe(14);
        expect(loadAnomalyConfig({ ANOMALY_FEEDBACK_TOLERANCE_FACTOR: '2' }).feedback.toleranceFactor).toBe(2);
        expect(loadAnomalyConfig({ ANOMALY_FEEDBACK_TOLERANCE_FACTOR: '0.5' }).feedback.toleranceFactor).toBe(1.25);
    });

    test('the fast path can be switched off', () => {
        expect(loadAnomalyConfig({ ANOMALY_FAST_PATH_ENABLED: 'false' }).fast.enabled).toBe(false);
        expect(loadAnomalyConfig({}).fast.enabled).toBe(true);
    });
});

describe('evaluateDeviation', () => {
    test('flags a large spike and reports its z-score and direction', () => {
        const result = evaluate('cpu_usage', { value: 90, mean: 40, stddev: 10 });

        expect(result.anomalous).toBe(true);
        expect(result.direction).toBe('spike');
        expect(result.zScore).toBeCloseTo(5, 5);
    });

    test('does not flag a reading inside the threshold', () => {
        const result = evaluate('cpu_usage', { value: 60, mean: 40, stddev: 10 });

        expect(result.anomalous).toBe(false);
        expect(result.reason).toBe('z_score');
    });

    test('severity is warning below the critical threshold and critical at or above it', () => {
        const warning = evaluate('cpu_usage', { value: 80, mean: 40, stddev: 10 });
        const critical = evaluate('cpu_usage', { value: 90, mean: 40, stddev: 10 });

        expect(warning.anomalous).toBe(true);
        expect(warning.severity).toBe('warning');
        expect(critical.severity).toBe('critical');
    });

    test('a drop in CPU is ignored because CPU only counts spikes', () => {
        const result = evaluate('cpu_usage', { value: 5, mean: 60, stddev: 5 });

        expect(result.anomalous).toBe(false);
        expect(result.direction).toBe('drop');
        expect(result.reason).toBe('direction');
    });

    test('network traffic counts both spikes and drops', () => {
        const spike = evaluate('network_in', { value: 5000, mean: 1000, stddev: 200 });
        const drop = evaluate('network_in', { value: 100, mean: 1000, stddev: 200 });

        expect(spike.anomalous).toBe(true);
        expect(spike.direction).toBe('spike');
        expect(drop.anomalous).toBe(true);
        expect(drop.direction).toBe('drop');
        expect(drop.zScore).toBeLessThan(0);
    });

    test('the minimum absolute delta blocks a tiny change on a very quiet metric', () => {
        // The raw z-score would be 4 (0.4 / 0.1), but CPU moved under 1 point.
        // The spread is floored at minAbsDelta / z threshold, so z stays small.
        const result = evaluate('cpu_usage', { value: 30.4, mean: 30, stddev: 0.1 });

        expect(result.anomalous).toBe(false);
        expect(Math.abs(result.zScore)).toBeLessThan(3);
    });

    test('the minimum absolute delta is in the metric unit (load average vs KB/s)', () => {
        // A 0.6 jump matters for load average but would be noise for network.
        const load = evaluate('load_avg', { value: 1.2, mean: 0.6, stddev: 0.05 });
        const network = evaluate('network_in', { value: 1000.6, mean: 1000, stddev: 0.05 });

        expect(load.anomalous).toBe(true);
        expect(network.anomalous).toBe(false);
    });

    test('the minimum ratio blocks a large z-score on a big baseline', () => {
        // Memory 90 -> 96 is a 6 point delta (passes) but only a 1.07x change.
        const result = evaluate('memory_usage', { value: 96, mean: 90, stddev: 0.5 });

        expect(result.anomalous).toBe(false);
        expect(result.reason).toBe('min_ratio');
    });

    test('a drop uses mean / value as its ratio', () => {
        const rule = { direction: 'both', minAbsDelta: 0, minRatio: 2, zThreshold: null };
        const mild = evaluateDeviation({ value: 70, mean: 100, stddev: 5 }, rule, config);
        const severe = evaluateDeviation({ value: 40, mean: 100, stddev: 5 }, rule, config);

        expect(mild.anomalous).toBe(false);
        expect(mild.reason).toBe('min_ratio');
        expect(severe.anomalous).toBe(true);
    });

    test('a flat baseline still catches a real jump instead of being ignored', () => {
        // stddev is exactly 0, so the old "stddev >= 0.01" rule skipped this.
        const result = evaluate('disk_usage', { value: 70, mean: 50, stddev: 0 });

        expect(result.anomalous).toBe(true);
        expect(Number.isFinite(result.zScore)).toBe(true);
    });

    test('a flat baseline does not flag a trivial change', () => {
        const result = evaluate('disk_usage', { value: 50.5, mean: 50, stddev: 0 });

        expect(result.anomalous).toBe(false);
    });

    test('a zero baseline mean does not break the ratio check', () => {
        const result = evaluate('swap_usage', { value: 40, mean: 0, stddev: 0 });

        expect(result.anomalous).toBe(true);
    });

    test('rejects non-finite input', () => {
        expect(evaluate('cpu_usage', { value: Number.NaN, mean: 1, stddev: 1 }).reason).toBe('invalid');
        expect(evaluate('cpu_usage', { value: 1, mean: Infinity, stddev: 1 }).anomalous).toBe(false);
    });

    test('a per-call z threshold overrides the default', () => {
        const sample = { value: 80, mean: 40, stddev: 10 };

        expect(evaluate('cpu_usage', sample).anomalous).toBe(true);
        expect(evaluate('cpu_usage', sample, { zThreshold: 4 }).anomalous).toBe(false);
    });

    describe('feedback tolerance', () => {
        const spike = { value: 90, mean: 40, stddev: 10 };

        test('holds back a spike no larger than the tolerated one', () => {
            const result = evaluate('cpu_usage', spike, { tolerance: { spike: 50, drop: null } });

            expect(result.anomalous).toBe(false);
            expect(result.reason).toBe('feedback');
            expect(result.severity).toBeNull();
        });

        test('reports a spike beyond the tolerance', () => {
            const result = evaluate('cpu_usage', spike, { tolerance: { spike: 49.9, drop: null } });

            expect(result.anomalous).toBe(true);
        });

        test('only applies to its own direction', () => {
            const result = evaluate(
                'network_in',
                { value: 5000, mean: 1000, stddev: 200 },
                { tolerance: { spike: null, drop: 100000 } }
            );

            expect(result.anomalous).toBe(true);
        });

        test('does not hide a reading that was already normal', () => {
            const result = evaluate(
                'cpu_usage',
                { value: 45, mean: 40, stddev: 10 },
                { tolerance: { spike: 50, drop: 50 } }
            );

            expect(result.reason).toBe('z_score');
        });

        test('no tolerance, or an empty one, changes nothing', () => {
            expect(evaluate('cpu_usage', spike).anomalous).toBe(true);
            expect(evaluate('cpu_usage', spike, { tolerance: { spike: null, drop: null } }).anomalous).toBe(true);
        });
    });

    test('a metric without a rule is evaluated in both directions with no guards', () => {
        const rule = getRule(config, 'brand_new_metric');
        const result = evaluateDeviation({ value: 1, mean: 10, stddev: 1 }, rule, config);

        expect(result.anomalous).toBe(true);
        expect(result.direction).toBe('drop');
    });
});
