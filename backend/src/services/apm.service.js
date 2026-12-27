// Split by concern into ./apm/; this file keeps the public interface.
const {
    HEALTH_THRESHOLDS,
    classifyServiceHealth,
    fetchServices
} = require('./apm/services');
const {
    LATENCY_AND_ERROR_COLUMNS
} = require('./apm/stats');
const {
    verifyHostOwnership,
    fetchTraces
} = require('./apm/traces');
const {
    fetchRouteSummary,
    fetchRouteDetail
} = require('./apm/routes');
const {
    fetchOverview,
    fetchTimeSeries
} = require('./apm/overview');

module.exports = {
    HEALTH_THRESHOLDS,
    LATENCY_AND_ERROR_COLUMNS,
    classifyServiceHealth,
    fetchServices,
    verifyHostOwnership,
    fetchTraces,
    fetchRouteSummary,
    fetchOverview,
    fetchTimeSeries,
    fetchRouteDetail
};
