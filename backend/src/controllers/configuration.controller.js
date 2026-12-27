const { isEmailConfigured } = require('../services/notification.service');
const { retentionDays: logRetentionDays } = require('../services/logRetention.service');
const metrics = require('../services/metricRollup.service');
const monitors = require('../services/monitorRollup.service');
const { ALERT_RETENTION_DAYS } = require('../services/alertRetention.service');
const { RUN_RETENTION_DAYS } = require('../services/apiTestRetention.service');

// Read-only facts about this server. Each value comes from the code that
// enforces it. `days: 0` means the data is kept forever.
const getConfiguration = (req, res) => {
    res.json({
        retention: [
            { label: 'Logs', days: logRetentionDays() },
            { label: 'Raw host metrics', days: metrics.RAW_RETENTION_DAYS },
            { label: 'Hourly host metrics', days: metrics.ROLLUP_1H_RETENTION_DAYS },
            { label: 'Request traces', days: metrics.TRACE_RETENTION_DAYS },
            { label: 'Raw monitor checks', days: monitors.RAW_RETENTION_DAYS },
            { label: 'Hourly monitor checks', days: monitors.ROLLUP_RETENTION_DAYS },
            { label: 'Alert history', days: ALERT_RETENTION_DAYS },
            { label: 'Anomalies', days: metrics.ANOMALY_RETENTION_DAYS },
            { label: 'API test runs', days: RUN_RETENTION_DAYS }
        ],
        email_enabled: isEmailConfigured(),
        prometheus_enabled: Boolean(process.env.PROMETHEUS_METRICS_TOKEN)
    });
};

module.exports = { getConfiguration };
