const express = require('express');
const { idParam } = require('../middleware/inputGuard.middleware');
const router = express.Router();
router.param('id', idParam());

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
