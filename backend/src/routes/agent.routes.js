const express = require('express');
const authenticateAgent = require('../middleware/agentAuth.middleware');
const logIngestRateLimit = require('../middleware/logIngestRateLimit.middleware');
const { receiveLogs } = require('../controllers/agent/logs.controller');
const {
    listAssignedMonitors,
    recordMonitorResult
} = require('../controllers/agent/monitors.controller');
const {
    receiveMetrics,
    receiveCustomMetrics
} = require('../controllers/agent/metrics.controller');
const { receiveProcesses } = require('../controllers/agent/processes.controller');
const {
    receiveTrace,
    receiveTraceBatch
} = require('../controllers/agent/traces.controller');

const router = express.Router();

// Every route identifies the host by its API key.
router.post('/logs', logIngestRateLimit, authenticateAgent, receiveLogs);
router.get('/monitors', authenticateAgent, listAssignedMonitors);
router.post('/monitor-results', authenticateAgent, recordMonitorResult);
router.post('/metrics', authenticateAgent, receiveMetrics);
router.post('/custom-metrics', authenticateAgent, receiveCustomMetrics);
router.post('/processes', authenticateAgent, receiveProcesses);
router.post('/traces', authenticateAgent, receiveTrace);
router.post('/traces/batch', authenticateAgent, receiveTraceBatch);

module.exports = router;
