const express = require('express');
const { idParam } = require('../middleware/inputGuard.middleware');
const router = express.Router();
router.param('id', idParam());
const { channelTestLimiter, limitWhen } = require('../middleware/channelTestRateLimit.middleware');

const {
    listChannels,
    createChannel,
    updateChannel,
    deleteChannel,
    testChannel,
    verifyChannel,
    resendVerification,
    rotateSigningSecret
} = require('../controllers/notificationChannels.controller');

router.get('/', listChannels);
router.post('/', limitWhen((req) => req.body?.type === 'email'), createChannel);
router.patch('/:id', limitWhen((req) => req.body?.email !== undefined), updateChannel);
router.delete('/:id', deleteChannel);
router.post('/:id/test', channelTestLimiter, testChannel);
router.post('/:id/verify', verifyChannel);
router.post('/:id/signing-secret', rotateSigningSecret);
router.post('/:id/send-verification', channelTestLimiter, resendVerification);

module.exports = router;