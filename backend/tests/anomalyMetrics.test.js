const {
    APM_ANOMALY_METRIC,
    APM_ANOMALY_METRIC_NAMES,
    ANOMALY_METRIC_NAMES,
    isKnownAnomalyMetric,
    describeAnomalyMetric,
    directionFromValues,
    serializeAnomaly
} = require('../src/config/anomalyMetrics');

describe('APM anomaly metric definitions', () => {
    test('registers all supported APM anomaly metrics', () => {
        expect(APM_ANOMALY_METRIC).toBe('apm_p95_ms');
        expect(APM_ANOMALY_METRIC_NAMES).toEqual([
            'apm_p95_ms',
            'apm_error_rate',
            'apm_throughput_drop'
        ]);

        for (const metric of APM_ANOMALY_METRIC_NAMES) {
            expect(isKnownAnomalyMetric(metric)).toBe(true);
            expect(ANOMALY_METRIC_NAMES).toContain(metric);
        }
    });

    test.each([
        ['apm_p95_ms', 'p95 latency', 'ms'],
        ['apm_error_rate', 'Error rate', '%'],
        ['apm_throughput_drop', 'Throughput', 'req/5m']
    ])('describes %s with the correct label and unit', (metric, label, unit) => {
        expect(describeAnomalyMetric(metric)).toEqual({ label, unit });
    });

    test('keeps host metric descriptions intact', () => {
        expect(describeAnomalyMetric('cpu_usage')).toEqual({
            label: 'CPU Usage',
            unit: '%'
        });
    });

    test('classifies throughput below its expected baseline as a drop', () => {
        expect(directionFromValues(40, 100)).toBe('drop');
        expect(directionFromValues(120, 100)).toBe('spike');
    });

    test('serializes APM throughput with its request-rate unit and direction', () => {
        const result = serializeAnomaly({
            id: 1,
            host_id: 10,
            metric_name: 'apm_throughput_drop',
            value: 40,
            baseline_mean: 100,
            baseline_stddev: 10,
            deviation_score: -6,
            severity: 'critical',
            timestamp: new Date('2026-12-01T10:00:00Z'),
            route: '/api/orders'
        });

        expect(result).toMatchObject({
            metric_label: 'Throughput',
            unit: 'req/5m',
            direction: 'drop',
            route: '/api/orders'
        });
    });
});
