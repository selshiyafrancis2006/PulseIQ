const { getRollupHealth } = require('../services/metricRollupHealth.service');
const { syncSharedHealth } = require('../services/sharedJobHealth.service');
const { sharedStateEnabled } = require('../config/sharedState');

function getMetricRollupHealth(req, res) {
    if (!sharedStateEnabled()) return res.json(getRollupHealth());

    return syncSharedHealth().then(() => res.json(getRollupHealth()));
}

module.exports = { getMetricRollupHealth };
