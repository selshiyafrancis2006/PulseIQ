const cron = require('node-cron');
const { runExclusive } = require('../services/jobLock.service');
const { syncSharedHealth } = require('../services/sharedJobHealth.service');
const {
    recomputeBaselines
} = require('../services/baseline.service');
const {
    recomputeApmBaselines
} = require('../services/apmAlerting.service');
const {
    recordRollupSuccess,
    recordRollupFailure,
    getJobState
} = require('../services/metricRollupHealth.service');
const { saveJobRun } = require('../services/jobRunStore.service');
const { ensureRollupHealthReady } = require('./rollup.job');

const inFlight = new Map();

function runOnce(name, run) {
    if (inFlight.has(name)) {
        return inFlight.get(name);
    }

    const promise = Promise.resolve().then(run);
    inFlight.set(name, promise);

    promise.finally(() => {
        if (inFlight.get(name) === promise) {
            inFlight.delete(name);
        }
    }).catch(() => {});

    return promise;
}

async function runTrackedBaseline(name, label, errorLabel, resultKey, task, trigger) {
    return runOnce(name, async () => {
        try {
            const ready = await ensureRollupHealthReady();

            if (!ready) {
                throw new Error('Background job health state could not be hydrated');
            }

            await syncSharedHealth();
            const value = await task();
            const result = { [resultKey]: value };

            recordRollupSuccess(name, new Date(), result);
            console.log(`${label}${trigger === 'startup' ? ' (startup)' : ''} complete:`, result);

            return result;
        } catch (err) {
            recordRollupFailure(name, err);
            console.error(errorLabel, err);
            return null;
        } finally {
            await saveJobRun(name, getJobState(name));
        }
    });
}

function runHostBaselines(trigger = 'scheduled') {
    return runTrackedBaseline(
        'baselines',
        'Metric baseline recomputation',
        'Baseline recomputation error:',
        'baselines',
        recomputeBaselines,
        trigger
    );
}

function runApmBaselines(trigger = 'scheduled') {
    return runTrackedBaseline(
        'apm-baselines',
        'APM route baseline recomputation',
        'APM baseline recomputation error:',
        'routes',
        recomputeApmBaselines,
        trigger
    );
}

const HALF_HOUR = 30 * 60 * 1000;

cron.schedule('*/30 * * * *', () =>
    runExclusive('baselines', runHostBaselines, { periodMs: HALF_HOUR }));
cron.schedule('*/30 * * * *', () =>
    runExclusive('apm-baselines', runApmBaselines, { periodMs: HALF_HOUR }));

// Startup execution is sequential, but a host failure does not block APM.
void (async () => {
    await runExclusive('baselines', () => runHostBaselines('startup'));
    await runExclusive('apm-baselines', () => runApmBaselines('startup'));
})();

module.exports = {
    runOnce,
    runHostBaselines,
    runApmBaselines
};