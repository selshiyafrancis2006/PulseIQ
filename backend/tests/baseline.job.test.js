jest.mock('node-cron', () => ({
    schedule: jest.fn()
}));

jest.mock('../src/services/baseline.service', () => ({
    recomputeBaselines: jest.fn()
}));

jest.mock('../src/services/apmAlerting.service', () => ({
    recomputeApmBaselines: jest.fn()
}));

jest.mock('../src/services/jobRunStore.service', () => ({
    saveJobRun: jest.fn(async () => {})
}));

jest.mock('../src/jobs/rollup.job', () => ({
    ensureRollupHealthReady: jest.fn(async () => true)
}));
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('baseline job', () => {
    let cron;
    let recomputeBaselines;
    let recomputeApmBaselines;
    let saveJobRun;
    let health;
    let job;
    let errorSpy;
    let logSpy;

    const loadJob = async () => {
        job = require('../src/jobs/baseline.job');
        await flush();
    };

    beforeEach(() => {
        jest.resetModules();

        errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

        cron = require('node-cron');
        ({ recomputeBaselines } = require('../src/services/baseline.service'));
        ({ recomputeApmBaselines } = require('../src/services/apmAlerting.service'));
        ({ saveJobRun } = require('../src/services/jobRunStore.service'));
        health = require('../src/services/metricRollupHealth.service');

        recomputeBaselines.mockResolvedValue(14);
        recomputeApmBaselines.mockResolvedValue(3);
    });

    afterEach(() => {
        errorSpy.mockRestore();
        logSpy.mockRestore();
    });

    test('schedules host and APM baselines every 30 minutes', async () => {
        await loadJob();

        expect(cron.schedule).toHaveBeenCalledTimes(2);
        expect(cron.schedule).toHaveBeenNthCalledWith(
            1, '*/30 * * * *', expect.any(Function)
        );
        expect(cron.schedule).toHaveBeenNthCalledWith(
            2, '*/30 * * * *', expect.any(Function)
        );
    });

    test('computes baselines once at startup instead of waiting for the first tick', async () => {
        await loadJob();

        expect(recomputeBaselines).toHaveBeenCalledTimes(1);
        expect(recomputeApmBaselines).toHaveBeenCalledTimes(1);
        expect(
            logSpy.mock.calls.some(([message]) =>
                message.includes('(startup)')
            )
        ).toBe(true);
    });

    test('starts the APM baselines after the host baselines have finished', async () => {
        await loadJob();

        expect(recomputeBaselines.mock.invocationCallOrder[0]).toBeLessThan(
            recomputeApmBaselines.mock.invocationCallOrder[0]
        );
    });

    test('records a successful run and how many baselines it wrote', async () => {
        await loadJob();

        expect(health.getJobState('baselines')).toMatchObject({
            lastSuccessAt: expect.any(String),
            lastError: null,
            consecutiveFailures: 0,
            lastResult: { baselines: 14 }
        });
        expect(saveJobRun).toHaveBeenCalledWith(
            'baselines',
            expect.objectContaining({
                lastSuccessAt: expect.any(String),
                consecutiveFailures: 0
            })
        );
    });

    test('records a failed run, logs it and keeps going', async () => {
        recomputeBaselines.mockRejectedValueOnce(new Error('baseline query failed'));

        await loadJob();

        expect(health.getJobState('baselines')).toMatchObject({
            lastSuccessAt: null,
            lastError: 'baseline query failed',
            consecutiveFailures: 1
        });
        expect(saveJobRun).toHaveBeenCalledWith(
            'baselines',
            expect.objectContaining({
                lastError: 'baseline query failed',
                consecutiveFailures: 1
            })
        );
        expect(errorSpy).toHaveBeenCalledWith(
            'Baseline recomputation error:',
            expect.objectContaining({ message: 'baseline query failed' })
        );
        // A failed host run does not stop the APM baselines.
        expect(recomputeApmBaselines).toHaveBeenCalledTimes(1);
    });

    test('a later success clears the failure count', async () => {
        recomputeBaselines.mockRejectedValueOnce(new Error('temporary'));
        await loadJob();

        await job.runHostBaselines();

        expect(health.getJobState('baselines')).toMatchObject({
            lastError: null,
            consecutiveFailures: 0,
            lastResult: { baselines: 14 }
        });
    });

    test('the scheduled tick runs the host baselines again', async () => {
        await loadJob();
        recomputeBaselines.mockClear();

        await cron.schedule.mock.calls[0][1]();

        expect(recomputeBaselines).toHaveBeenCalledTimes(1);
    });

    test('the scheduled APM tick logs a failure instead of throwing', async () => {
        await loadJob();
        recomputeApmBaselines.mockRejectedValueOnce(new Error('apm baseline failed'));

        await expect(cron.schedule.mock.calls[1][1]()).resolves.toBeNull();

        expect(errorSpy).toHaveBeenCalledWith(
            'APM baseline recomputation error:',
            expect.objectContaining({ message: 'apm baseline failed' })
        );
    });

    test('a second trigger waits for a run that is still going instead of overlapping it', async () => {
        let finish;
        recomputeBaselines.mockImplementationOnce(
            () => new Promise((resolve) => { finish = resolve; })
        );

        job = require('../src/jobs/baseline.job');
        await flush();

        const second = job.runHostBaselines();
        await flush();

        expect(recomputeBaselines).toHaveBeenCalledTimes(1);

        finish(5);
        await second;

        expect(recomputeBaselines).toHaveBeenCalledTimes(1);
        expect(health.getJobState('baselines').lastResult).toEqual({ baselines: 5 });
    });
});

describe('baselines job health', () => {
    let health;

    beforeEach(() => {
        jest.resetModules();
        health = require('../src/services/metricRollupHealth.service');
    });

    test('is reported by the rollup health with a 90 minute freshness window', () => {
        const result = health.getRollupHealth();

        expect(result.jobs.baselines).toMatchObject({
            status: 'never_succeeded',
            staleAfterSeconds: 90 * 60,
            lastResult: null
        });
    });

    test('goes stale after three missed 30 minute runs', () => {
        const completedAt = new Date('2026-12-01T00:00:00.000Z');

        health.recordRollupSuccess('baselines', completedAt, { baselines: 4 });

        expect(
            health.getRollupHealth(new Date('2026-12-01T01:30:00.000Z')).jobs.baselines.status
        ).toBe('healthy');
        expect(
            health.getRollupHealth(new Date('2026-12-01T01:30:01.000Z')).jobs.baselines.status
        ).toBe('stale');
    });
});
