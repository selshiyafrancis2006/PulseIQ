const express = require('express');
const router = express.Router();

const {
    createWindow,
    listWindows,
    updateWindow,
    endWindow,
    deleteWindow
} = require('../controllers/maintenanceWindows.controller');

const {
    createSchedule,
    listSchedules,
    cancelSchedule
} = require('../controllers/maintenanceSchedules.controller');

router.get('/schedules', listSchedules);
router.post('/schedules', createSchedule);
router.delete('/schedules/:id', cancelSchedule);

router.get('/', listWindows);
router.post('/', createWindow);
router.patch('/:id', updateWindow);
router.post('/:id/end', endWindow);
router.delete('/:id', deleteWindow);

module.exports = router;