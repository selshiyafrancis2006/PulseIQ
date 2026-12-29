const express = require('express');
const { getConfig, getPreview, updateConfig } = require('../controllers/statusPage.controller');
const {
    getIncidents,
    createIncident,
    addIncidentUpdate,
    editIncident,
    deleteIncident,
    editIncidentUpdate,
    deleteIncidentUpdate
} = require('../controllers/statusPageIncident.controller');

const { clearCacheOnChange } = require('../services/statusPageCache');

const { idParam } = require('../middleware/inputGuard.middleware');
const router = express.Router();
router.param('id', idParam());
router.param('updateId', idParam());
router.use(clearCacheOnChange);

router.get('/', getConfig);
router.put('/', updateConfig);
router.get('/preview', getPreview);

router.get('/incidents', getIncidents);
router.post('/incidents', createIncident);
router.patch('/incidents/:id', editIncident);
router.delete('/incidents/:id', deleteIncident);
router.post('/incidents/:id/updates', addIncidentUpdate);
router.patch('/incidents/:id/updates/:updateId', editIncidentUpdate);
router.delete('/incidents/:id/updates/:updateId', deleteIncidentUpdate);

module.exports = router;
