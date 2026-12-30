// A job runs on one instance, so the others read its outcome from job_runs.
const { sharedStateEnabled } = require('../config/sharedState');
const { loadJobRuns } = require('./jobRunStore.service');
const { mergeRollupHealth } = require('./metricRollupHealth.service');

async function syncSharedHealth() {
    if (sharedStateEnabled()) mergeRollupHealth(await loadJobRuns());
}

module.exports = { syncSharedHealth };
