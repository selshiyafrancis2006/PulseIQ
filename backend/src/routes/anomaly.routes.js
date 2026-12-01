const express = require('express');
const router = express.Router();

const { getAnomalies, getDetectionStatus, updateAnomalyStatus, muteAnomalySeries } = require('../controllers/anomaly.controller');

router.get('/', getAnomalies);
router.get('/status', getDetectionStatus);
router.patch('/:id/status', updateAnomalyStatus);
router.post('/mute', muteAnomalySeries);

module.exports = router;
