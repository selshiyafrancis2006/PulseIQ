const { getApmSeverity } = require('../src/services/apmAlerting.service');

describe('getApmSeverity', () => {
    test('p95 latency becomes Critical at twice the rule threshold', () => {
        expect(getApmSeverity('apm_p95_ms', '>', 1000, 1999))
            .toBe('Warning');
        expect(getApmSeverity('apm_p95_ms', '>', 1000, 2000))
            .toBe('Critical');
    });

    test('error rate becomes Critical at twice the rule threshold', () => {
        expect(getApmSeverity('apm_error_rate', '>=', 10, 19.99))
            .toBe('Warning');
        expect(getApmSeverity('apm_error_rate', '>=', 10, 20))
            .toBe('Critical');
    });

    test('downward rules remain Warning', () => {
        expect(getApmSeverity('apm_p95_ms', '<', 1000, 2000))
            .toBe('Warning');
    });

    test('throughput drop becomes Critical at 90', () => {
        expect(getApmSeverity('apm_throughput_drop', '<', 30, 89))
            .toBe('Warning');
        expect(getApmSeverity('apm_throughput_drop', '<', 30, 90))
            .toBe('Critical');
    });
});
