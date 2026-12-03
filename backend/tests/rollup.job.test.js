jest.mock('node-cron', () => ({
    schedule: jest.fn()
}));

jest.mock('../src/services/metricRollup.service', () => ({
    withMetricRollupLock: jest.fn(async (callback) => callback({ query: jest.fn() })),
    rollup5Minute: jest.fn(),
    rollup1Hour: jest.fn(),
    cleanupRawMetrics: jest.fn(),
    cleanupCustomMetrics: jest.fn(),
    cleanupHistoricalData: jest.fn(),
    RAW_RETENTION_DAYS: 3
}));

jest.mock('../src/services/apmRollup.service', () => ({
    rollupApm5Minute: jest.fn(),
    cleanupApmRollups: jest.fn()
}));

jest.mock('../src/services/baseline.service', () => ({
    runHourlyAnomalyDetection: jest.fn(),
    runFastAnomalyDetection: jest.fn()
}));

const mockDispatchAnomalyNotifications = jest.fn();

jest.mock('../src/services/anomalyNotification.service', () => ({
    dispatchAnomalyNotifications: mockDispatchAnomalyNotifications
}));

jest.mock('../src/services/jobRunStore.service', () => ({
    saveJobRun: jest.fn(async () => {}),
    loadJobRunsStrict: jest.fn(async () => [])
}));

jest.mock('../src/services/monitorRollup.service', () => ({
    rollupRecentMonitorResults: jest.fn(),
    cleanupMonitorResults: jest.fn()
}));

jest.mock('../src/services/hostProcessRollup.service', () => ({
    rollupAndCleanupHostProcesses: jest.fn()
}));

jest.mock('../src/services/metricRollupAlert.service', () => ({
    processRollupAlerts: jest.fn().mockResolvedValue({})
}));

describe('metric rollup scheduler', () => {
    let cron;
    let withMetricRollupLock;
    let rollup5Minute;
    let rollup1Hour;
    let rollupApm5Minute;
    let runHourlyAnomalyDetection;
    let runFastAnomalyDetection;

    beforeEach(() => {
        jest.resetModules();

        cron = require('node-cron');

        ({
            withMetricRollupLock,
            rollup5Minute,
            rollup1Hour
        } = require('../src/services/metricRollup.service'));

        withMetricRollupLock.mockImplementation(async (callback) => callback({ query: jest.fn() }));
        rollup5Minute.mockResolvedValue();
        rollup1Hour.mockResolvedValue();

        ({ rollupApm5Minute } = require('../src/services/apmRollup.service'));
        rollupApm5Minute.mockResolvedValue();

        mockDispatchAnomalyNotifications.mockReset();
        mockDispatchAnomalyNotifications.mockResolvedValue({ sent: 0 });

        ({ runHourlyAnomalyDetection, runFastAnomalyDetection } = require('../src/services/baseline.service'));
        runHourlyAnomalyDetection.mockResolvedValue({ examined: 0, detected: 0 });
        runFastAnomalyDetection.mockResolvedValue({ examined: 0, detected: 0, extended: 0 });

        require('../src/jobs/rollup.job');
    });

    test('runs APM rollup after metric rollup using the same transaction client', async () => {
        let transactionClient;

        withMetricRollupLock.mockImplementation(async (callback) => {
            transactionClient = { query: jest.fn() };
            return callback(transactionClient);
        });

        await cron.schedule.mock.calls[0][1]();

        expect(rollup5Minute).toHaveBeenCalledWith(transactionClient);
        expect(rollupApm5Minute).toHaveBeenCalledWith(transactionClient);
        expect(rollup5Minute.mock.invocationCallOrder[0])
            .toBeLessThan(rollupApm5Minute.mock.invocationCallOrder[0]);
    });
    test('runs fast anomaly detection only after both five-minute rollups commit', async () => {
        let rollupCommitted = false;

        withMetricRollupLock.mockImplementation(async (callback) => {
            const result = await callback({ query: jest.fn() });
            rollupCommitted = true;
            return result;
        });

        runFastAnomalyDetection.mockImplementation(async () => {
            expect(rollupCommitted).toBe(true);
            return { examined: 3, detected: 1, extended: 0 };
        });

        await cron.schedule.mock.calls[0][1]();

        expect(rollup5Minute).toHaveBeenCalledTimes(1);
        expect(rollupApm5Minute).toHaveBeenCalledTimes(1);
        expect(runFastAnomalyDetection).toHaveBeenCalledTimes(1);
        expect(rollupApm5Minute.mock.invocationCallOrder[0])
            .toBeLessThan(runFastAnomalyDetection.mock.invocationCallOrder[0]);
    });

    test('skips fast anomaly detection when either five-minute rollup fails', async () => {
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        try {
            rollup5Minute.mockRejectedValueOnce(new Error('Metric rollup failed'));

            await cron.schedule.mock.calls[0][1]();

            expect(runFastAnomalyDetection).not.toHaveBeenCalled();

            rollupApm5Minute.mockRejectedValueOnce(new Error('APM rollup failed'));

            await cron.schedule.mock.calls[0][1]();

            expect(runFastAnomalyDetection).not.toHaveBeenCalled();
        } finally {
            errorSpy.mockRestore();
        }
    });

    test('records fast detection failure independently from five-minute rollup health', async () => {
        const { saveJobRun } = require('../src/services/jobRunStore.service');
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        try {
            runFastAnomalyDetection.mockRejectedValueOnce(
                new Error('Fast anomaly detection failed')
            );

            await cron.schedule.mock.calls[0][1]();

            expect(rollup5Minute).toHaveBeenCalledTimes(1);
            expect(rollupApm5Minute).toHaveBeenCalledTimes(1);
            expect(runFastAnomalyDetection).toHaveBeenCalledTimes(1);

            expect(saveJobRun).toHaveBeenCalledWith(
                '5m',
                expect.objectContaining({
                    lastError: null,
                    consecutiveFailures: 0
                })
            );

            expect(saveJobRun).toHaveBeenLastCalledWith(
                'anomaly-fast',
                expect.objectContaining({
                    lastError: 'Fast anomaly detection failed',
                    consecutiveFailures: 1
                })
            );
        } finally {
            errorSpy.mockRestore();
        }
    });
    test('resets fast anomaly detection health after recovery', async () => {
        const { saveJobRun } = require('../src/services/jobRunStore.service');
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        try {
            runFastAnomalyDetection.mockRejectedValueOnce(
                new Error('Temporary fast detection failure')
            );

            const fiveMinuteCallback = cron.schedule.mock.calls[0][1];

            await fiveMinuteCallback();

            expect(saveJobRun).toHaveBeenLastCalledWith(
                'anomaly-fast',
                expect.objectContaining({
                    lastError: 'Temporary fast detection failure',
                    consecutiveFailures: 1
                })
            );

            saveJobRun.mockClear();

            await fiveMinuteCallback();

            expect(runFastAnomalyDetection).toHaveBeenCalledTimes(2);

            expect(saveJobRun).toHaveBeenLastCalledWith(
                'anomaly-fast',
                expect.objectContaining({
                    lastSuccessAt: expect.any(String),
                    lastError: null,
                    consecutiveFailures: 0
                })
            );
        } finally {
            errorSpy.mockRestore();
        }
    });
    test('dispatches pending anomaly notifications after fast detection', async () => {
        mockDispatchAnomalyNotifications.mockResolvedValue({ sent: 1 });

        await cron.schedule.mock.calls[0][1]();

        expect(runFastAnomalyDetection).toHaveBeenCalledTimes(1);
        expect(mockDispatchAnomalyNotifications).toHaveBeenCalledTimes(1);
        expect(runFastAnomalyDetection.mock.invocationCallOrder[0]).toBeLessThan(
            mockDispatchAnomalyNotifications.mock.invocationCallOrder[0]
        );
    });

    test('dispatches pending anomaly notifications after hourly detection', async () => {
        mockDispatchAnomalyNotifications.mockResolvedValue({ sent: 1 });

        await cron.schedule.mock.calls[1][1]();

        expect(runHourlyAnomalyDetection).toHaveBeenCalledTimes(1);
        expect(mockDispatchAnomalyNotifications).toHaveBeenCalledTimes(1);
        expect(runHourlyAnomalyDetection.mock.invocationCallOrder[0]).toBeLessThan(
            mockDispatchAnomalyNotifications.mock.invocationCallOrder[0]
        );
    });

    test('registers serialized metric schedules with noOverlap', () => {
        expect(cron.schedule).toHaveBeenNthCalledWith(
            1,
            '*/5 * * * *',
            expect.any(Function),
            { noOverlap: true }
        );

        expect(cron.schedule).toHaveBeenNthCalledWith(
            2,
            '2 * * * *',
            expect.any(Function),
            { noOverlap: true }
        );
    });

    test('runs hourly anomaly detection after the rollup commits, in its own transaction', async () => {
        const rollupClients = [];
        let rollupCommitted = false;

        withMetricRollupLock.mockImplementation(async (callback) => {
            const client = { query: jest.fn() };
            rollupClients.push(client);
            const result = await callback(client);
            rollupCommitted = true;
            return result;
        });

        runHourlyAnomalyDetection.mockImplementation(async () => {
            // The rollup transaction must be finished before detection starts.
            expect(rollupCommitted).toBe(true);
            return { examined: 0, detected: 0 };
        });

        await cron.schedule.mock.calls[1][1]();

        expect(rollup1Hour).toHaveBeenCalledTimes(1);
        expect(rollup1Hour).toHaveBeenCalledWith(rollupClients[0]);
        expect(withMetricRollupLock).toHaveBeenCalledTimes(1);
        expect(runHourlyAnomalyDetection).toHaveBeenCalledTimes(1);
        // Detection opens its own transaction, so it is given no rollup client.
        expect(runHourlyAnomalyDetection).toHaveBeenCalledWith();
        expect(rollup1Hour.mock.invocationCallOrder[0]).toBeLessThan(
            runHourlyAnomalyDetection.mock.invocationCallOrder[0]
        );
    });

    test('does not run hourly anomaly detection when the hourly rollup fails', async () => {
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        try {
            rollup1Hour.mockRejectedValueOnce(new Error('Hourly rollup failed'));

            await cron.schedule.mock.calls[1][1]();

            expect(runHourlyAnomalyDetection).not.toHaveBeenCalled();
        } finally {
            errorSpy.mockRestore();
        }
    });
    test('waits for the 5-minute rollup before starting the hourly rollup', async () => {
        let finishFiveMinute;

        rollup5Minute.mockImplementation(
            () => new Promise((resolve) => {
                finishFiveMinute = resolve;
            })
        );

        const fiveMinuteCallback = cron.schedule.mock.calls[0][1];
        const hourlyCallback = cron.schedule.mock.calls[1][1];

        const fiveMinuteRun = fiveMinuteCallback();

        await Promise.resolve();

        expect(rollup5Minute).toHaveBeenCalledTimes(1);

        const hourlyRun = hourlyCallback();

        await Promise.resolve();

        expect(rollup1Hour).not.toHaveBeenCalled();

        finishFiveMinute();

        await Promise.all([fiveMinuteRun, hourlyRun]);

        expect(rollup1Hour).toHaveBeenCalledTimes(1);
    });

    test('continues processing after a metric rollup fails', async () => {
        const errorSpy = jest
            .spyOn(console, 'error')
            .mockImplementation(() => {});

        try {
            rollup5Minute.mockRejectedValueOnce(
                new Error('Simulated rollup failure')
            );

            const fiveMinuteCallback = cron.schedule.mock.calls[0][1];
            const hourlyCallback = cron.schedule.mock.calls[1][1];

            await fiveMinuteCallback();
            await hourlyCallback();

            expect(rollup1Hour).toHaveBeenCalledTimes(1);
            expect(errorSpy).toHaveBeenCalled();
        } finally {
            errorSpy.mockRestore();
        }
    });

    test('saves the state of a metric rollup after it succeeds', async () => {
        const { saveJobRun } = require('../src/services/jobRunStore.service');

        await cron.schedule.mock.calls[0][1]();

        expect(saveJobRun).toHaveBeenCalledWith(
            '5m',
            expect.objectContaining({
                lastSuccessAt: expect.any(String),
                consecutiveFailures: 0
            })
        );
    });

    test('saves the failure of a metric rollup', async () => {
        const { saveJobRun } = require('../src/services/jobRunStore.service');
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        try {
            rollup1Hour.mockRejectedValueOnce(new Error('Simulated hourly failure'));

            await cron.schedule.mock.calls[1][1]();

            expect(saveJobRun).toHaveBeenCalledWith(
                '1h',
                expect.objectContaining({
                    lastError: 'Simulated hourly failure',
                    consecutiveFailures: 1
                })
            );
        } finally {
            errorSpy.mockRestore();
        }
    });

    test('a detection failure is recorded without undoing the committed rollup', async () => {
        const { saveJobRun } = require('../src/services/jobRunStore.service');
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        try {
            runHourlyAnomalyDetection.mockRejectedValueOnce(
                new Error('Hourly anomaly detection failed')
            );

            await cron.schedule.mock.calls[1][1]();

            expect(rollup1Hour).toHaveBeenCalledTimes(1);
            expect(runHourlyAnomalyDetection).toHaveBeenCalledTimes(1);

            // The rollup transaction itself succeeded and was saved as such...
            expect(saveJobRun).toHaveBeenNthCalledWith(
                1,
                '1h',
                expect.objectContaining({ lastError: null, consecutiveFailures: 0 })
            );
            // ...and the detection failure is reported separately afterwards.
            expect(saveJobRun).toHaveBeenLastCalledWith(
                'anomaly-hourly',
                expect.objectContaining({
                    lastError: 'Hourly anomaly detection failed',
                    consecutiveFailures: 1
                })
            );
        } finally {
            errorSpy.mockRestore();
        }
    });
    test('tracks the daily cleanup as one job that succeeds when every step succeeds', async () => {
        const { saveJobRun } = require('../src/services/jobRunStore.service');
        const { cleanupApmRollups } = require('../src/services/apmRollup.service');
        const cleanup = cron.schedule.mock.calls.find((call) => call[0] === '0 3 * * *')[1];

        await cleanup();

        expect(cleanupApmRollups).toHaveBeenCalledTimes(1);
        expect(saveJobRun).toHaveBeenCalledWith(
            'cleanup',
            expect.objectContaining({
                lastSuccessAt: expect.any(String),
                consecutiveFailures: 0
            })
        );
    });

    test('custom metric cleanup runs and does not block later cleanup steps when it fails', async () => {
        const { saveJobRun } = require('../src/services/jobRunStore.service');
        const { cleanupRawMetrics, cleanupCustomMetrics, cleanupHistoricalData } =
            require('../src/services/metricRollup.service');
        const { cleanupMonitorResults } =
            require('../src/services/monitorRollup.service');
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        try {
            cleanupCustomMetrics.mockRejectedValueOnce(
                new Error('Custom metric cleanup failed')
            );

            const cleanup = cron.schedule.mock.calls.find((call) => call[0] === '0 3 * * *')[1];

            await cleanup();

            expect(cleanupRawMetrics).toHaveBeenCalled();
            expect(cleanupCustomMetrics).toHaveBeenCalled();
            expect(cleanupHistoricalData).toHaveBeenCalled();
            expect(cleanupMonitorResults).toHaveBeenCalled();

            expect(saveJobRun).toHaveBeenCalledWith(
                'cleanup',
                expect.objectContaining({
                    lastError: 'Custom metric cleanup failed',
                    consecutiveFailures: 1
                })
            );
        } finally {
            errorSpy.mockRestore();
        }
    });
    test('a failing cleanup step still runs the other steps and records a failure', async () => {
        const { saveJobRun } = require('../src/services/jobRunStore.service');
        const { cleanupRawMetrics, cleanupHistoricalData } =
            require('../src/services/metricRollup.service');
        const { cleanupMonitorResults } =
            require('../src/services/monitorRollup.service');
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        try {
            cleanupRawMetrics.mockRejectedValueOnce(new Error('Raw cleanup failed'));

            const cleanup = cron.schedule.mock.calls.find((call) => call[0] === '0 3 * * *')[1];

            await cleanup();

            expect(cleanupHistoricalData).toHaveBeenCalled();
            expect(cleanupMonitorResults).toHaveBeenCalled();
            expect(saveJobRun).toHaveBeenCalledWith(
                'cleanup',
                expect.objectContaining({
                    lastError: 'Raw cleanup failed',
                    consecutiveFailures: 1
                })
            );
        } finally {
            errorSpy.mockRestore();
        }
    });
});

describe('metric rollup scheduler - saved job state', () => {
    test('restores saved state when the backend starts', async () => {
        jest.resetModules();

        const { loadJobRunsStrict } = require('../src/services/jobRunStore.service');

        loadJobRunsStrict.mockResolvedValueOnce([
            {
                jobName: '5m',
                lastSuccessAt: '2026-11-20T11:58:00.000Z',
                lastFailureAt: null,
                lastError: null,
                consecutiveFailures: 0
            }
        ]);

        require('../src/jobs/rollup.job');
        await new Promise((resolve) => setImmediate(resolve));

        const health = require('../src/services/metricRollupHealth.service');

        expect(health.getJobState('5m').lastSuccessAt).toBe('2026-11-20T11:58:00.000Z');
    });
});
describe('metric rollup scheduler - hydration retry', () => {
    beforeEach(() => {
        jest.resetModules();
    });

    test('does not mark health ready when strict hydration fails', async () => {
        const { loadJobRunsStrict } =
            require('../src/services/jobRunStore.service');

        loadJobRunsStrict.mockRejectedValueOnce(
            new Error('Database unavailable')
        );

        const errorSpy = jest
            .spyOn(console, 'error')
            .mockImplementation(() => {});

        try {
            const { ensureRollupHealthReady } =
                require('../src/jobs/rollup.job');

            await expect(ensureRollupHealthReady()).resolves.toBe(false);

            expect(loadJobRunsStrict).toHaveBeenCalledTimes(1);
            expect(errorSpy).toHaveBeenCalledWith(
                'Could not restore saved job run state:',
                expect.objectContaining({
                    message: 'Database unavailable'
                })
            );
        } finally {
            errorSpy.mockRestore();
        }
    });

    test('retries failed hydration and restores saved state after recovery', async () => {
        const { loadJobRunsStrict } =
            require('../src/services/jobRunStore.service');

        loadJobRunsStrict
            .mockRejectedValueOnce(new Error('Database unavailable'))
            .mockResolvedValueOnce([
                {
                    jobName: '5m',
                    lastSuccessAt: '2026-11-20T11:58:00.000Z',
                    lastFailureAt: null,
                    lastError: null,
                    consecutiveFailures: 0
                }
            ]);

        const errorSpy = jest
            .spyOn(console, 'error')
            .mockImplementation(() => {});

        try {
            const { ensureRollupHealthReady } =
                require('../src/jobs/rollup.job');

            await expect(ensureRollupHealthReady()).resolves.toBe(false);
            await expect(ensureRollupHealthReady()).resolves.toBe(true);

            expect(loadJobRunsStrict).toHaveBeenCalledTimes(2);

            const health = require('../src/services/metricRollupHealth.service');

            expect(health.getJobState('5m').lastSuccessAt)
                .toBe('2026-11-20T11:58:00.000Z');
        } finally {
            errorSpy.mockRestore();
        }
    });
});


describe('metric rollup alert scheduler', () => {
    beforeEach(() => {
        jest.resetModules();
    });

    test('registers a non-overlapping once-per-minute alert check', () => {
        const cron = require('node-cron');

        require('../src/jobs/rollup.job');

        expect(cron.schedule).toHaveBeenNthCalledWith(
            7,
            '* * * * *',
            expect.any(Function),
            { noOverlap: true }
        );
    });

    test('evaluates rollup alerts after health hydration succeeds', async () => {
        const { processRollupAlerts } =
            require('../src/services/metricRollupAlert.service');

        const { runRollupAlertCheck } =
            require('../src/jobs/rollup.job');

        await runRollupAlertCheck();

        expect(processRollupAlerts).toHaveBeenCalledTimes(1);
        expect(processRollupAlerts).toHaveBeenCalledWith(
            expect.objectContaining({
                jobs: expect.any(Object)
            })
        );
    });

    test('skips alert evaluation when health hydration fails', async () => {
        const { loadJobRunsStrict } =
            require('../src/services/jobRunStore.service');

        const { processRollupAlerts } =
            require('../src/services/metricRollupAlert.service');

        loadJobRunsStrict.mockRejectedValueOnce(
            new Error('Database unavailable')
        );

        const errorSpy = jest
            .spyOn(console, 'error')
            .mockImplementation(() => {});

        try {
            const { runRollupAlertCheck } =
                require('../src/jobs/rollup.job');

            await runRollupAlertCheck();

            expect(processRollupAlerts).not.toHaveBeenCalled();
        } finally {
            errorSpy.mockRestore();
        }
    });
});


describe('metric rollup scheduler - remaining job paths', () => {
    let cron;
    let errorSpy;
    let logSpy;

    const findJob = (expression) =>
        cron.schedule.mock.calls.find((call) => call[0] === expression)[1];

    beforeEach(() => {
        jest.resetModules();

        errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

        cron = require('node-cron');
        require('../src/jobs/rollup.job');
    });

    afterEach(() => {
        errorSpy.mockRestore();
        logSpy.mockRestore();
    });

    test('hourly monitor rollup reports how many buckets it upserted', async () => {
        const { rollupRecentMonitorResults } =
            require('../src/services/monitorRollup.service');

        rollupRecentMonitorResults.mockResolvedValueOnce(7);

        await findJob('5 * * * *')();

        expect(rollupRecentMonitorResults).toHaveBeenCalledWith(3);
        expect(logSpy).toHaveBeenCalledWith(
            'Monitor rollup complete: 7 hourly buckets upserted'
        );
    });

    test('hourly monitor rollup logs a failure instead of throwing', async () => {
        const { rollupRecentMonitorResults } =
            require('../src/services/monitorRollup.service');

        rollupRecentMonitorResults.mockRejectedValueOnce(new Error('monitor db down'));

        await expect(findJob('5 * * * *')()).resolves.toBeUndefined();

        expect(errorSpy).toHaveBeenCalledWith(
            'Monitor rollup error:',
            expect.objectContaining({ message: 'monitor db down' })
        );
    });

    test('hourly process history job rolls up and reports retention counts', async () => {
        const { rollupAndCleanupHostProcesses } =
            require('../src/services/hostProcessRollup.service');

        rollupAndCleanupHostProcesses.mockResolvedValueOnce({
            rolledUpRows: 12,
            rawDeleted: 34,
            rollupsDeleted: 2
        });

        await findJob('10 * * * *')();

        expect(rollupAndCleanupHostProcesses).toHaveBeenCalledTimes(1);
        expect(logSpy).toHaveBeenCalledWith(
            'Process history rollup complete: 12 buckets updated, 34 raw samples removed, 2 hourly rows removed'
        );
    });

    test('hourly process history job logs failures without throwing', async () => {
        const { rollupAndCleanupHostProcesses } =
            require('../src/services/hostProcessRollup.service');

        rollupAndCleanupHostProcesses.mockRejectedValueOnce(
            new Error('process history db down')
        );

        await expect(findJob('10 * * * *')()).resolves.toBeUndefined();

        expect(errorSpy).toHaveBeenCalledWith(
            'Process history rollup error:',
            expect.objectContaining({ message: 'process history db down' })
        );
    });

    test('daily cleanup records a failure when only the historical cleanup fails', async () => {
        const { saveJobRun } = require('../src/services/jobRunStore.service');
        const { cleanupRawMetrics, cleanupHistoricalData } =
            require('../src/services/metricRollup.service');
        const { cleanupMonitorResults } =
            require('../src/services/monitorRollup.service');

        cleanupHistoricalData.mockRejectedValueOnce(new Error('Historical cleanup failed'));

        const cleanup = cron.schedule.mock.calls.find((call) => call[0] === '0 3 * * *')[1];

            await cleanup();

        expect(cleanupRawMetrics).toHaveBeenCalled();
        expect(cleanupMonitorResults).toHaveBeenCalled();
        expect(saveJobRun).toHaveBeenCalledWith(
            'cleanup',
            expect.objectContaining({
                lastError: 'Historical cleanup failed',
                consecutiveFailures: 1
            })
        );
    });

    test('daily cleanup records a failure when only the monitor cleanup fails', async () => {
        const { saveJobRun } = require('../src/services/jobRunStore.service');
        const { cleanupMonitorResults } =
            require('../src/services/monitorRollup.service');

        cleanupMonitorResults.mockRejectedValueOnce(new Error('Monitor cleanup failed'));

        const cleanup = cron.schedule.mock.calls.find((call) => call[0] === '0 3 * * *')[1];

            await cleanup();

        expect(saveJobRun).toHaveBeenCalledWith(
            'cleanup',
            expect.objectContaining({
                lastError: 'Monitor cleanup failed',
                consecutiveFailures: 1
            })
        );
    });

    test('daily cleanup reports the first error when several steps fail', async () => {
        const { saveJobRun } = require('../src/services/jobRunStore.service');
        const { cleanupRawMetrics, cleanupHistoricalData } =
            require('../src/services/metricRollup.service');
        const { cleanupMonitorResults } =
            require('../src/services/monitorRollup.service');

        cleanupRawMetrics.mockRejectedValueOnce(new Error('first failure'));
        cleanupHistoricalData.mockRejectedValueOnce(new Error('second failure'));
        cleanupMonitorResults.mockRejectedValueOnce(new Error('third failure'));

        const cleanup = cron.schedule.mock.calls.find((call) => call[0] === '0 3 * * *')[1];

            await cleanup();

        expect(saveJobRun).toHaveBeenCalledWith(
            'cleanup',
            expect.objectContaining({
                lastError: 'first failure',
                consecutiveFailures: 1
            })
        );
    });

    test('the alert check logs an error instead of throwing when alert processing fails', async () => {
        const { processRollupAlerts } =
            require('../src/services/metricRollupAlert.service');
        const { runRollupAlertCheck } = require('../src/jobs/rollup.job');

        processRollupAlerts.mockRejectedValueOnce(new Error('notification outage'));

        await expect(runRollupAlertCheck()).resolves.toBeUndefined();

        expect(errorSpy).toHaveBeenCalledWith(
            'Metric rollup alert check failed:',
            expect.objectContaining({ message: 'notification outage' })
        );
    });

    test('saved job state is loaded once and reused after it is ready', async () => {
        const { loadJobRunsStrict } = require('../src/services/jobRunStore.service');
        const { ensureRollupHealthReady } = require('../src/jobs/rollup.job');

        await expect(ensureRollupHealthReady()).resolves.toBe(true);
        await expect(ensureRollupHealthReady()).resolves.toBe(true);
        await expect(ensureRollupHealthReady()).resolves.toBe(true);

        expect(loadJobRunsStrict).toHaveBeenCalledTimes(1);
    });

    test('reconciles 26 hours of APM rollups using the shared transaction client', async () => {
        const { withMetricRollupLock } = require('../src/services/metricRollup.service');
        const { rollupApm5Minute } = require('../src/services/apmRollup.service');
        let transactionClient;

        withMetricRollupLock.mockImplementation(async (callback) => {
            transactionClient = { query: jest.fn() };
            return callback(transactionClient);
        });

        const reconciliation = cron.schedule.mock.calls.find(
            ([expression]) => expression === '7 * * * *'
        );

        expect(reconciliation).toBeDefined();
        expect(reconciliation[2]).toEqual({ noOverlap: true });

        await reconciliation[1]();

        expect(rollupApm5Minute).toHaveBeenCalledTimes(1);

        const [client, range] = rollupApm5Minute.mock.calls[0];

        expect(client).toBe(transactionClient);
        expect(range.from).toBeInstanceOf(Date);
        expect(range.to).toBeInstanceOf(Date);
        expect(range.to.getTime() - range.from.getTime()).toBe(
            26 * 60 * 60 * 1000
        );
        expect(range.from.getTime() % 300000).toBe(0);
        expect(range.to.getTime() % 300000).toBe(0);
    });
});
