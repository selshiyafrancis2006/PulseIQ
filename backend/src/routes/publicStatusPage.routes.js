const express = require('express');
const { getPublicPage } = require('../controllers/statusPage.controller');
const {
    getPublicIncidents,
    getPublicHistory,
    getPublicFeed,
    postSubscribe,
    postConfirm,
    postUnsubscribe
} = require('../controllers/publicStatusIncident.controller');
const { subscribeLimiter } = require('../middleware/publicRateLimit.middleware');

const router = express.Router();

router.post('/subscriptions/confirm', postConfirm);
router.post('/subscriptions/unsubscribe', postUnsubscribe);
router.post('/:slug/subscribers', subscribeLimiter, postSubscribe);
router.get('/:slug/feed.xml', getPublicFeed);
router.get('/:slug/incidents', getPublicIncidents);
router.get('/:slug/history', getPublicHistory);
router.get('/:slug', getPublicPage);

module.exports = router;
