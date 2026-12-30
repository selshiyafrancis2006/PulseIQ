const cron = require('node-cron');
const { runExclusive } = require('../services/jobLock.service');
const { syncSharedHealth } = require('../services/sharedJobHealth.service');
const { sharedStateEnabled } = require('../config/sharedState');
const {
    recordRollupSuccess,
    recordRollupFailure,
    getJobState,
    hydrateRollupHealth,
    getRollupHealth
} = require('../services/metricRollupHealth.service');
const { processRollupAlerts } = require('../services/metricRollupAlert.service');
const { saveJobRun, loadJobRunsStrict } = require('../services/jobRunStore.service');
const {
    withMetricRollupLock,
    rollup5Minute,
    rollup1Hour,
    cleanupRawMetrics,
    cleanupCustomMetrics,
    cleanupHistoricalData,
    RAW_RETENTION_DAYS
} = require('../services/metricRollup.service');
const { rollupApm5Minute, cleanupApmRollups } = require('../services/apmRollup.service');
const { runHourlyAnomalyDetection, runFastAnomalyDetection } = require('../services/baseline.service');
const { dispatchAnomalyNotifications } = require('../services/anomalyNotification.service');
// Monitor results rollups and retention
const {
    rollupRecentMonitorResults,
    cleanupMonitorResults
} = require('../services/monitorRollup.service');
const {
    rollupAndCleanupHostProcesses
} = require('../services/hostProcessRollup.service');
const { cleanupApiTestRuns } = require('../services/apiTestRetention.service');
const { cleanupAlerts } = require('../services/alertRetention.service');


// Serialize both metric rollups so the hourly job cannot race the 5-minute job.
let metricRollupQueue = Promise.resolve();

const enqueueMetricRollup = (rollup) => {
    const execution = metricRollupQueue.then(() => rollup());
    metricRollupQueue = execution.catch(() => undefined);
    return execution;
};

// Saves the job's current state so it survives a restart.
const persistJobState = (jobName) => saveJobRun(jobName, getJobState(jobName));

// Hydrate saved health state before stale-health evaluation.
let rollupHealthReady = false;
let rollupHealthLoading = null;

async function ensureRollupHealthReady() {
    if (rollupHealthReady) return true;

    if (!rollupHealthLoading) {
        rollupHealthLoading = loadJobRunsStrict()
            .then((rows) => {
                hydrateRollupHealth(rows);
                rollupHealthReady = true;
                return true;
            })
            .catch((err) => {
                console.error('Could not restore saved job run state:', err);
                return false;
            })
            .finally(() => {
                rollupHealthLoading = null;
            });
    }

    return rollupHealthLoading;
}

// Track metric rollup outcomes without changing their shared execution queue.
// Resolves to true when the rollup committed.
async function runTrackedMetricRollup(jobName, rollup, label) {
    let succeeded = false;

    try {
        await enqueueMetricRollup(() => withMetricRollupLock((client) => rollup(client)));
        recordRollupSuccess(jobName);
        succeeded = true;
        console.log(`${label} metric rollup complete`);
    } catch (err) {
        recordRollupFailure(jobName, err);
        console.error(`${label} rollup error:`, err);
    }

    await persistJobState(jobName);

    return succeeded;
}

// 5-minute rollup - runs every 5 minutes
const runFiveMinuteRollups = async (client) => {
    await rollup5Minute(client);
    await rollupApm5Minute(client);
};
async function runTrackedFastAnomalyDetection() {
    try {
        const summary = await runFastAnomalyDetection();

        if (summary.detected || summary.extended) {
            console.log('Fast anomaly detection complete:', summary);
        }

        recordRollupSuccess('anomaly-fast');
    } catch (err) {
        recordRollupFailure('anomaly-fast', err);
        console.error('Fast anomaly detection error:', err);
    }

    try {
        await dispatchAnomalyNotifications();
    } catch (err) {
        console.error('Fast-path anomaly notification dispatch failed:', err);
    }
    await persistJobState('anomaly-fast');
}

cron.schedule('*/5 * * * *', () => runExclusive('rollup-5m', async () => {
    // Only when shared, so a single instance starts its work at once.
    if (sharedStateEnabled()) await syncSharedHealth();
        const rolledUp = await runTrackedMetricRollup(
            '5m',
            runFiveMinuteRollups,
            '5-minute'
        );

        if (rolledUp) {
            await runTrackedFastAnomalyDetection();
        }
}, { periodMs: 5 * 60 * 1000 }), { noOverlap: true });

// Anomaly detection runs in its own transaction after the hourly rollup commits.
// Detection failures are tracked independently under 'anomaly-hourly'.

async function runTrackedAnomalyDetection() {
    try {
        const summary = await runHourlyAnomalyDetection();
        recordRollupSuccess('anomaly-hourly', new Date(), {
            anomalyDetection: summary
        });
        console.log('Hourly anomaly detection complete:', summary);
    } catch (err) {
        recordRollupFailure('anomaly-hourly', err);
        console.error('Hourly anomaly detection error:', err);
    }

    try {
        await dispatchAnomalyNotifications();
    } catch (err) {
        console.error('Hourly anomaly notification dispatch failed:', err);
    }
    await persistJobState('anomaly-hourly');
}
// 1-hour rollup - runs at minute 2 of every hour
cron.schedule('2 * * * *', () => runExclusive('rollup-1h', async () => {
    // Only when shared, so a single instance starts its work at once.
    if (sharedStateEnabled()) await syncSharedHealth();
        const rolledUp = await runTrackedMetricRollup('1h', rollup1Hour, '1-hour');

        if (rolledUp) {
            await runTrackedAnomalyDetection();
        }
}, { periodMs: 60 * 60 * 1000 }), { noOverlap: true });
// Hourly monitor results rollup - runs at minute 5 of every hour
const runApmReconciliation = async (client) => {
    // Reprocess the previous 26 hours of completed 5-minute buckets.
    const bucketMs = 5 * 60 * 1000;
    const to = new Date(Math.floor(Date.now() / bucketMs) * bucketMs);
    const from = new Date(to.getTime() - 26 * 60 * 60 * 1000);

    return rollupApm5Minute(client, { from, to });
};

cron.schedule('7 * * * *', () => runExclusive('apm-reconciliation', async () => {
    // Only when shared, so a single instance starts its work at once.
    if (sharedStateEnabled()) await syncSharedHealth();
        await runTrackedMetricRollup(
            'apm-reconciliation',
            runApmReconciliation,
            'APM reconciliation'
        );
}, { periodMs: 60 * 60 * 1000 }), { noOverlap: true });
cron.schedule('5 * * * *', () => runExclusive('monitor-rollup', async () => {
    // Only when shared, so a single instance starts its work at once.
    if (sharedStateEnabled()) await syncSharedHealth();
        try {
            const buckets = await rollupRecentMonitorResults(3);
            console.log(`Monitor rollup complete: ${buckets} hourly buckets upserted`);
        } catch (err) {
            console.error('Monitor rollup error:', err);
        }
}, { periodMs: 60 * 60 * 1000 }), { noOverlap: true });

// Hourly process history rollup and retention - runs at minute 10.
cron.schedule('10 * * * *', () => runExclusive('process-rollup', async () => {
    // Only when shared, so a single instance starts its work at once.
    if (sharedStateEnabled()) await syncSharedHealth();
        try {
            const result = await rollupAndCleanupHostProcesses();
            console.log(
                'Process history rollup complete: ' +
                result.rolledUpRows + ' buckets updated, ' +
                result.rawDeleted + ' raw samples removed, ' +
                result.rollupsDeleted + ' hourly rows removed'
            );

            if (result.eventsDeleted > 0) {
                console.log(`Process event retention: ${result.eventsDeleted} events removed`);
            }
        } catch (err) {
            console.error('Process history rollup error:', err);
        }
}, { periodMs: 60 * 60 * 1000 }), { noOverlap: true });
// Daily retention cleanup - runs at 3 AM
cron.schedule('0 3 * * *', () => runExclusive('retention-cleanup', async () => {
    // Only when shared, so a single instance starts its work at once.
    if (sharedStateEnabled()) await syncSharedHealth();
        // The three cleanup steps are tracked as one job: it counts as successful
        // only when every step finished, and the first error is what is reported.
        let firstError = null;

        try {
            const deletedRawMetrics = await cleanupRawMetrics();
            console.log(
                `Retention cleanup: removed ${deletedRawMetrics} raw metric rows older than ${RAW_RETENTION_DAYS} days`
            );
        } catch (err) {
            firstError = firstError || err;
            console.error('Raw metric retention cleanup error:', err);
        }

        try {
            const deletedCustomMetrics = await cleanupCustomMetrics();
            console.log(
                `Retention cleanup: removed ${deletedCustomMetrics} custom metric rows older than ${RAW_RETENTION_DAYS} days`
            );
        } catch (err) {
            firstError = firstError || err;
            console.error('Custom metric retention cleanup error:', err);
        }
        try {
            const deletedCounts = await cleanupHistoricalData();
            console.log('Historical retention cleanup complete:', deletedCounts);
        } catch (err) {
            firstError = firstError || err;
            console.error('Historical retention cleanup error:', err);
        }

        // API test run history retention
        try {
            const summary = await cleanupApiTestRuns();
            console.log('API test run retention complete:', summary);
        } catch (err) {
            firstError = firstError || err;
            console.error('API test run retention error:', err);
        }

        // Alert history and notification outbox retention
        try {
            const summary = await cleanupAlerts();
            console.log('Alert retention complete:', summary);
        } catch (err) {
            firstError = firstError || err;
            console.error('Alert retention error:', err);
        }

        // APM rollup retention
        try {
            const deletedApmRollups = await cleanupApmRollups();
            console.log(`APM rollup retention complete: ${deletedApmRollups} rows removed`);
        } catch (err) {
            firstError = firstError || err;
            console.error('APM rollup retention cleanup error:', err);
        }
        // Monitor results retention
        try {
            const summary = await cleanupMonitorResults();
            console.log('Monitor results retention complete:', summary);
        } catch (err) {
            firstError = firstError || err;
            console.error('Monitor results retention error:', err);
        }

        if (firstError) {
            recordRollupFailure('cleanup', firstError);
        } else {
            recordRollupSuccess('cleanup');
        }

        await persistJobState('cleanup');
}, { periodMs: 24 * 60 * 60 * 1000 }), { noOverlap: true });


// Start hydration during scheduler startup; failed attempts remain retryable.
void ensureRollupHealthReady();

async function runRollupAlertCheck() {
    try {
        const ready = await ensureRollupHealthReady();

        if (!ready) {
            return;
        }

        await processRollupAlerts(getRollupHealth());
    } catch (err) {
        console.error('Metric rollup alert check failed:', err);
    }
}

cron.schedule(
    '* * * * *',
    () => runExclusive('rollup-alerts', async () => {
        await syncSharedHealth();
        await runRollupAlertCheck();
    }, { periodMs: 60 * 1000 }),
    { noOverlap: true }
);

module.exports = {
    ensureRollupHealthReady,
    runRollupAlertCheck
};
