const express = require('express');
const router = express.Router();

const db = require('../config/db');

const {
    getAlerts,
    getRules,
    postRule,
    putRule,
    deleteRuleController,
    postAcknowledgeAlert
} = require('../controllers/alerts.controller');

const {
    postApmRule,
    putApmRule,
    deleteApmRule
} = require('../controllers/apmAlertRules.controller');

const { APM_METRICS } = require('../services/apmAlerting.service');
const { enforceAlertRuleLimit } = require('../middleware/alertRuleLimit.middleware');

router.get('/alerts', getAlerts);
router.post('/alerts/:id/acknowledge', postAcknowledgeAlert);

router.get('/alert-rules', getRules);

router.post('/alert-rules', enforceAlertRuleLimit, (req, res, next) => {
    if (APM_METRICS.includes(req.body?.metric_name)) {
        return postApmRule(req, res, next);
    }

    return postRule(req, res, next);
});

router.put('/alert-rules/:id', async (req, res, next) => {
    try {
        if (!/^[1-9]\d*$/.test(String(req.params.id)) ||
            !Number.isSafeInteger(Number(req.params.id))) {
            return putRule(req, res, next);
        }

        const result = await db.query(
            'SELECT metric_name FROM alert_rules WHERE id = $1 AND user_id = $2',
            [Number(req.params.id), req.user.id]
        );

        if (result.rows.length > 0 &&
            APM_METRICS.includes(result.rows[0].metric_name)) {
            return putApmRule(req, res, next);
        }

        return putRule(req, res, next);
    } catch (err) {
        console.error('Failed to dispatch alert rule update:', err);
        return res.status(500).json({ error: 'Failed to update alert rule' });
    }
});

router.delete('/alert-rules/:id', async (req, res, next) => {
    try {
        if (!/^[1-9]\d*$/.test(String(req.params.id)) ||
            !Number.isSafeInteger(Number(req.params.id))) {
            return deleteRuleController(req, res, next);
        }

        const result = await db.query(
            'SELECT metric_name, is_default FROM alert_rules WHERE id = $1 AND user_id = $2',
            [Number(req.params.id), req.user.id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Alert rule not found' });
        }

        if (APM_METRICS.includes(result.rows[0].metric_name)) {
            return deleteApmRule(req, res, next);
        }

        if (result.rows[0].is_default === true) {
            return res.status(404).json({ error: 'Alert rule not found' });
        }

        return deleteRuleController(req, res, next);
    } catch (err) {
        console.error('Failed to dispatch alert rule deletion:', err);
        return res.status(500).json({ error: 'Failed to delete alert rule' });
    }
});

module.exports = router;
