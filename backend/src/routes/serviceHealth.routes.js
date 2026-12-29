const express = require('express');

const {
    getServiceHealthController,
    getServiceHealthDetailsController
} = require('../controllers/serviceHealth.controller');

const {
    listGroups,
    getGroup,
    createGroupController,
    updateGroupController,
    deleteGroupController
} = require('../controllers/serviceHealthGroups.controller');

const { idParam } = require('../middleware/inputGuard.middleware');
const router = express.Router();
router.param('groupId', idParam());

router.get('/', getServiceHealthController);

// Group routes must be registered before /:serviceId.
router.get('/groups', listGroups);
router.post('/groups', createGroupController);
router.get('/groups/:groupId', getGroup);
router.put('/groups/:groupId', updateGroupController);
router.delete('/groups/:groupId', deleteGroupController);

router.get('/:serviceId', getServiceHealthDetailsController);

module.exports = router;
