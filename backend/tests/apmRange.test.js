const {
    APM_RANGES,
    DEFAULT_APM_RANGE,
    resolveApmRange
} = require('../src/utils/apmRange');

describe('resolveApmRange', () => {
    test('defaults to one hour when the range is missing', () => {
        expect(DEFAULT_APM_RANGE).toBe('1h');

        const expected = {
            key: '1h',
            seconds: 3600,
            bucketSeconds: 60
        };

        expect(resolveApmRange(undefined)).toEqual(expected);
        expect(resolveApmRange(null)).toEqual(expected);
        expect(resolveApmRange('')).toEqual(expected);
    });

    test('maps each supported dashboard range to its configuration', () => {
        expect(Object.keys(APM_RANGES)).toEqual([
            '15m', '1h', '6h', '24h', '7d'
        ]);

        expect(resolveApmRange('15m')).toEqual({
            key: '15m',
            seconds: 900,
            bucketSeconds: 30
        });

        expect(resolveApmRange('1h')).toEqual({
            key: '1h',
            seconds: 3600,
            bucketSeconds: 60
        });

        expect(resolveApmRange('6h')).toEqual({
            key: '6h',
            seconds: 21600,
            bucketSeconds: 300
        });

        expect(resolveApmRange('24h')).toEqual({
            key: '24h',
            seconds: 86400,
            bucketSeconds: 900
        });

        expect(resolveApmRange('7d')).toEqual({
            key: '7d',
            seconds: 604800,
            bucketSeconds: 3600
        });
    });

    test('rejects unknown values, including inherited object keys', () => {
        expect(resolveApmRange('1m')).toBeNull();
        expect(resolveApmRange('2h')).toBeNull();
        expect(resolveApmRange('1 hour')).toBeNull();
        expect(resolveApmRange('constructor')).toBeNull();
        expect(resolveApmRange('__proto__')).toBeNull();
        expect(resolveApmRange(3600)).toBeNull();
    });
});
