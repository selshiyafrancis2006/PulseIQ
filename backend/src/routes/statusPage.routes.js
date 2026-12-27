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

const router = express.Router();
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
