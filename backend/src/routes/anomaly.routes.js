const express = require('express');
const router = express.Router();

const {
    getAnomalies,
    getDetectionStatus,
    updateAnomalyStatus,
    muteAnomalySeries,
    getAnomalyMutes,
    cancelAnomalyMute
} = require('../controllers/anomaly.controller');

router.get('/', getAnomalies);
router.get('/status', getDetectionStatus);
router.get('/mutes', getAnomalyMutes);
router.delete('/mutes/:id', cancelAnomalyMute);
router.patch('/:id/status', updateAnomalyStatus);
router.post('/mute', muteAnomalySeries);

module.exports = router;
