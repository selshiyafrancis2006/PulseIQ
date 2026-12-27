// Split by concern into ./apmAlerting/; this file keeps the public interface.
const {
    APM_METRICS,
    OPERATORS,
    METRIC_LABELS,
    hasServiceColumn,
    resetServiceColumnCache,
    getApmSeverity
} = require('./apmAlerting/config');
const {
    evaluateApmRules
} = require('./apmAlerting/rules');
const {
    recomputeApmBaselines
} = require('./apmAlerting/baselines');
const {
    detectApmAnomalies
} = require('./apmAlerting/anomalies');

module.exports = {
    APM_METRICS,
    OPERATORS,
    METRIC_LABELS,
    evaluateApmRules,
    recomputeApmBaselines,
    detectApmAnomalies,
    hasServiceColumn,
    resetServiceColumnCache,
    getApmSeverity
};
