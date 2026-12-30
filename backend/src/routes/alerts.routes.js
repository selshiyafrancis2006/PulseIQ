const express = require('express');
const { idParam } = require('../middleware/inputGuard.middleware');
const router = express.Router();
router.param('id', idParam('A valid alert id is required'));

const db = require('../config/db');

const {
    getAlertHistory,
    getAlertHistoryFilters,
    getAlertHistoryVersion,
    getAlertEvents,
    getAlerts,
    getRules,
    postRule,
    postRulePreview,
    putRule,
    deleteRuleController,
    postAcknowledgeAlert,
    postBulkAcknowledgeAlerts,
    postUndoAcknowledgeAlerts,
    getAlertHistoryExport,
    getAlertDetails
} = require('../controllers/alerts.controller');

const {
    postApmRule,
    putApmRule,
    deleteApmRule
} = require('../controllers/apmAlertRules.controller');

const { APM_METRICS } = require('../services/apmAlerting.service');
const { createLimiter } = require('../middleware/publicRateLimit.middleware');

// A preview replays up to three days of samples, and the form requests one
// after every change, so it is limited per user.
const previewLimiter = createLimiter({
    name: 'alert-preview',
    limit: 60,
    keyGenerator: (req) => `alert-rule-preview:${req.user.id}`,
    message: 'Too many previews. Please retry later.'
});

const exportLimiter = createLimiter({
    name: 'alert-export',
    limit: 10,
    keyGenerator: (req) => `alert-history-export:${req.user.id}`,
    message: 'Too many exports. Please retry later.'
});

const {
    fetchProcessRules,
    createProcessRule,
    updateProcessRule,
    deleteProcessRule
} = require('../services/processAlerting.service');

router.get('/process-rules', async (req, res) => {
    try {
        const rules = await fetchProcessRules(req.user.id);
        return res.json(rules);
    } catch (error) {
        console.error('Failed to fetch watched process rules:', error);
        return res.status(500).json({ error: 'Failed to fetch process rules' });
    }
});

router.post('/process-rules', async (req, res) => {
    try {
        const rule = await createProcessRule(req.user.id, req.body || {});
        return res.status(201).json(rule);
    } catch (error) {
        console.error('Failed to create watched process rule:', error);
        return res.status(error.status || 500).json({
            error: error.status ? error.message : 'Failed to create process rule'
        });
    }
});

router.put('/process-rules/:id', async (req, res) => {
    try {
        if (!/^[1-9]\d*$/.test(String(req.params.id)) ||
            !Number.isSafeInteger(Number(req.params.id)) || Number(req.params.id) > 2147483647) {
            return res.status(400).json({ error: 'Invalid process rule id' });
        }

        const rule = await updateProcessRule(
            Number(req.params.id),
            req.user.id,
            req.body || {}
        );

        if (!rule) {
            return res.status(404).json({ error: 'Process rule not found' });
        }

        return res.json(rule);
    } catch (error) {
        console.error('Failed to update watched process rule:', error);
        return res.status(error.status || 500).json({
            error: error.status ? error.message : 'Failed to update process rule'
        });
    }
});

router.delete('/process-rules/:id', async (req, res) => {
    try {
        if (!/^[1-9]\d*$/.test(String(req.params.id)) ||
            !Number.isSafeInteger(Number(req.params.id)) || Number(req.params.id) > 2147483647) {
            return res.status(400).json({ error: 'Invalid process rule id' });
        }

        const deleted = await deleteProcessRule(
            Number(req.params.id),
            req.user.id
        );

        if (!deleted) {
            return res.status(404).json({ error: 'Process rule not found' });
        }

        return res.json({ message: 'Process rule deleted', id: deleted.id });
    } catch (error) {
        console.error('Failed to delete watched process rule:', error);
        return res.status(500).json({ error: 'Failed to delete process rule' });
    }
});

router.get('/alerts/history', getAlertHistory);
router.get('/alerts/history/filters', getAlertHistoryFilters);
router.get('/alerts/history/version', getAlertHistoryVersion);
router.get('/alerts/history/export', exportLimiter, getAlertHistoryExport);
router.get('/alerts/:id/events', getAlertEvents);
router.get('/alerts/:id/details', getAlertDetails);
router.get('/alerts', getAlerts);
router.post('/alerts/acknowledge/bulk', postBulkAcknowledgeAlerts);
router.post('/alerts/acknowledge/undo', postUndoAcknowledgeAlerts);
router.post('/alerts/:id/acknowledge', postAcknowledgeAlert);

router.get('/alert-rules', getRules);

// What a rule would have done over the last hours, without saving it.
router.post('/alert-rules/preview', previewLimiter, postRulePreview);

router.post('/alert-rules', (req, res, next) => {
    if (APM_METRICS.includes(req.body?.metric_name)) {
        return postApmRule(req, res, next);
    }

    return postRule(req, res, next);
});

router.put('/alert-rules/:id', async (req, res, next) => {
    try {
        if (!/^[1-9]\d*$/.test(String(req.params.id)) ||
            !Number.isSafeInteger(Number(req.params.id)) || Number(req.params.id) > 2147483647) {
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

        // A host rule cannot turn into an APM rule: it would skip APM
        // validation and keep host-only settings.
        if (result.rows.length > 0 &&
            APM_METRICS.includes(req.body?.metric_name)) {
            return res.status(400).json({
                error: 'A host rule cannot be changed into an APM rule. Create an APM rule instead.'
            });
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
            !Number.isSafeInteger(Number(req.params.id)) || Number(req.params.id) > 2147483647) {
            return deleteRuleController(req, res, next);
        }

        const result = await db.query(
            'SELECT metric_name FROM alert_rules WHERE id = $1 AND user_id = $2',
            [Number(req.params.id), req.user.id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Alert rule not found' });
        }

        if (APM_METRICS.includes(result.rows[0].metric_name)) {
            return deleteApmRule(req, res, next);
        }

        return deleteRuleController(req, res, next);
    } catch (err) {
        console.error('Failed to dispatch alert rule deletion:', err);
        return res.status(500).json({ error: 'Failed to delete alert rule' });
    }
});

module.exports = router;
