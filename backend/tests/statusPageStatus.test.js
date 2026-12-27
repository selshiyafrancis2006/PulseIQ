const { getOverallStatus } = require('../src/services/statusPageStatus');

test.each([
    [['UP', 'UP'], [], 'OPERATIONAL'],
    [['DOWN', 'UP'], [], 'PARTIAL_OUTAGE'],
    [['DOWN', 'UNKNOWN'], [], 'PARTIAL_OUTAGE'],
    [['DOWN', 'MAINTENANCE'], [], 'PARTIAL_OUTAGE'],
    [['DOWN', 'DOWN'], [], 'MAJOR_OUTAGE'],
    [['UP'], ['minor'], 'DEGRADED'],
    [['UP'], ['major'], 'PARTIAL_OUTAGE'],
    [['UP'], ['minor', 'critical'], 'MAJOR_OUTAGE'],
    [['DOWN', 'UP'], ['minor'], 'PARTIAL_OUTAGE'],
    [['UNKNOWN'], [], 'UNKNOWN'],
    [[], [], 'UNKNOWN'],
    [[], ['major'], 'PARTIAL_OUTAGE'],
    [['UP', 'MAINTENANCE'], [], 'MAINTENANCE']
])('monitors %j with open incidents %j give %s', (monitors, impacts, expected) => {
    expect(getOverallStatus(monitors, impacts)).toBe(expected);
});
