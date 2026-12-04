const express = require('express');
const controller = require('../controllers/apiTest.controller');
const { apiTestRunLimiter } = require('../middleware/apiTestRateLimit.middleware');

const router = express.Router();

router.get('/', controller.listApiTests);
router.post('/', controller.createApiTest);
router.get('/:id/runs', controller.listApiTestRuns);
router.get('/:id/trends', controller.getApiTestTrend);
router.post('/:id/run', apiTestRunLimiter, controller.executeApiTest);
router.get('/:id', controller.getApiTest);
router.patch('/:id', controller.updateApiTest);
router.delete('/:id', controller.deleteApiTest);

module.exports = router;
