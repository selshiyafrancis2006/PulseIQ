const db = require('../config/db');
const { APM_METRICS, OPERATORS, hasServiceColumn } =
    require('../services/apmAlerting.service');
const {
    DuplicateRuleError,
    findDuplicateRule,
    identityChanged,
    lockUserRules
} = require('../services/alertRuleDuplicates.service');

const MAX_RULES_PER_USER = 100;

function isInt(value, min, max) {
    return Number.isInteger(value) && value >= min && value <= max;
}

function optionalText(value, field, errors) {
    if (value === undefined || value === null || value === '') return null;

    if (typeof value !== 'string' || value.length > 255) {
        errors.push(`${field} must be a string of at most 255 characters`);
        return null;
    }

    return value.trim() || null;
}

// Validates a request body. Returns { errors, value }.
function validateApmRule(body) {
    const errors = [];
    const input = body && typeof body === 'object' ? body : {};

    if (!APM_METRICS.includes(input.metric_name)) {
        errors.push(`metric_name must be one of: ${APM_METRICS.join(', ')}`);
    }

    const isDrop = input.metric_name === 'apm_throughput_drop';
    const operator = isDrop ? '>=' : input.operator ?? '>';

    if (!OPERATORS.includes(operator)) {
        errors.push(`operator must be one of: ${OPERATORS.join(', ')}`);
    }

    const threshold = Number(input.threshold);

    if (
        input.threshold === undefined ||
        input.threshold === null ||
        input.threshold === '' ||
        !Number.isFinite(threshold) ||
        threshold < 0
    ) {
        errors.push('threshold must be a non-negative number');
    } else if (
        (input.metric_name === 'apm_error_rate' ||
            input.metric_name === 'apm_throughput_drop') &&
        threshold > 100
    ) {
        errors.push('threshold must be between 0 and 100 for this metric');
    }

    const duration = input.duration === undefined ? 1 : Number(input.duration);
    const windowMinutes =
        input.window_minutes === undefined ? 5 : Number(input.window_minutes);
    const minRequests =
        input.min_requests === undefined ? 20 : Number(input.min_requests);

    if (!isInt(duration, 1, 60)) {
        errors.push('duration must be a whole number from 1 to 60');
    }

    if (!isInt(windowMinutes, 1, 60)) {
        errors.push('window_minutes must be a whole number from 1 to 60');
    }

    if (!isInt(minRequests, 1, 1000000)) {
        errors.push('min_requests must be a whole number of at least 1');
    }

    let hostId = null;

    if (input.host_id !== undefined && input.host_id !== null && input.host_id !== '') {
        hostId = Number(input.host_id);

        if (!Number.isSafeInteger(hostId) || hostId < 1) {
            errors.push('host_id must be a positive whole number');
        }
    }

    const service = optionalText(input.service_name, 'service_name', errors);
    const route = optionalText(input.route, 'route', errors);

    const severity = input.severity ?? 'warning';

    if (!['warning', 'critical'].includes(severity)) {
        errors.push('severity must be warning or critical');
    }

    return {
        errors,
        value: {
            severity,
            metric_name: input.metric_name,
            operator,
            threshold,
            duration,
            window_minutes: windowMinutes,
            min_requests: minRequests,
            host_id: hostId,
            service_name: service,
            route
        }
    };
}

const postApmRule = async (req, res) => {
    let client;
    let inTransaction = false;

    try {
        const { errors, value } = validateApmRule(req.body);

        if (errors.length > 0) {
            return res.status(400).json({ error: errors[0], errors });
        }

        const isActive = req.body.is_active ?? true;

        if (typeof isActive !== 'boolean') {
            return res.status(400).json({ error: 'is_active must be a boolean' });
        }

        if (value.service_name && !(await hasServiceColumn())) {
            return res.status(400).json({
                error: 'Service-scoped rules need the service model ' +
                    'migration, which is not installed yet'
            });
        }

        client = await db.connect();
        await client.query('BEGIN');
        inTransaction = true;

        await lockUserRules(client, req.user.id);

        if (value.host_id !== null) {
            const host = await client.query(
                'SELECT id FROM hosts WHERE id = $1 AND user_id = $2',
                [value.host_id, req.user.id]
            );

            if (host.rows.length === 0) {
                return res.status(404).json({ error: 'Host not found' });
            }
        }

        const duplicateId = await findDuplicateRule(
            client,
            req.user.id,
            value
        );

        if (duplicateId !== null) {
            throw new DuplicateRuleError(duplicateId);
        }

        const count = await client.query(
            `SELECT COUNT(*)::int AS n
             FROM alert_rules
             WHERE user_id = $1 AND metric_name = ANY($2::text[])`,
            [req.user.id, APM_METRICS]
        );

        if (count.rows[0].n >= MAX_RULES_PER_USER) {
            return res.status(400).json({
                error: `You can have at most ${MAX_RULES_PER_USER} APM rules`
            });
        }

        const result = await client.query(
            `INSERT INTO alert_rules
                (user_id, metric_name, operator, threshold, duration,
                 host_id, service_name, route, window_minutes, min_requests,
                 is_active, severity)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
             RETURNING *`,
            [
                req.user.id,
                value.metric_name,
                value.operator,
                value.threshold,
                value.duration,
                value.host_id,
                value.service_name,
                value.route,
                value.window_minutes,
                value.min_requests,
                isActive,
                value.severity
            ]
        );

        await client.query('COMMIT');
        inTransaction = false;

        return res.status(201).json(result.rows[0]);
    } catch (err) {
        if (err.code === 'DUPLICATE_RULE') {
            return res.status(409).json({
                error: err.message,
                existing_rule_id: err.existingRuleId
            });
        }

        console.error('Failed to create APM alert rule:', err);
        return res.status(500).json({ error: 'Failed to create alert rule' });
    } finally {
        if (inTransaction && client) {
            await client.query('ROLLBACK').catch(() => {});
        }
        if (client) client.release();
    }
};

const putApmRule = async (req, res) => {
    let client;
    let inTransaction = false;

    try {
        const id = Number(req.params.id);

        if (!Number.isSafeInteger(id) || id < 1) {
            return res.status(400).json({ error: 'A valid rule id is required' });
        }

        const allowedFields = [
            'metric_name', 'operator', 'threshold', 'duration',
            'window_minutes', 'min_requests', 'host_id',
            'service_name', 'route', 'is_active', 'severity'
        ];

        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const unknownFields = Object.keys(body).filter(
            field => !allowedFields.includes(field)
        );

        if (unknownFields.length > 0) {
            return res.status(400).json({
                error: `Unsupported APM rule field: ${unknownFields[0]}`
            });
        }

        if (Object.keys(body).length === 0) {
            return res.status(400).json({
                error: 'At least one rule field is required'
            });
        }

        if (
            Object.prototype.hasOwnProperty.call(body, 'is_active') &&
            typeof body.is_active !== 'boolean'
        ) {
            return res.status(400).json({
                error: 'is_active must be a boolean'
            });
        }

        client = await db.connect();
        await client.query('BEGIN');
        inTransaction = true;

        await lockUserRules(client, req.user.id);

        const existingResult = await client.query(
            `SELECT *
             FROM alert_rules
             WHERE id = $1 AND user_id = $2
               AND metric_name = ANY($3::text[])
             FOR UPDATE`,
            [id, req.user.id, APM_METRICS]
        );

        const existing = existingResult.rows[0];

        if (!existing) {
            return res.status(404).json({ error: 'APM alert rule not found' });
        }

        const merged = { ...existing, ...body };
        const { errors, value } = validateApmRule(merged);

        if (errors.length > 0) {
            return res.status(400).json({ error: errors[0], errors });
        }

        if (value.host_id !== null) {
            const host = await client.query(
                'SELECT id FROM hosts WHERE id = $1 AND user_id = $2',
                [value.host_id, req.user.id]
            );

            if (host.rows.length === 0) {
                return res.status(404).json({ error: 'Host not found' });
            }
        }

        if (value.service_name && !(await hasServiceColumn())) {
            return res.status(400).json({
                error: 'Service-scoped rules need the service model migration'
            });
        }

        if (identityChanged(existing, value)) {
            const duplicateId = await findDuplicateRule(
                client,
                req.user.id,
                value,
                id
            );

            if (duplicateId !== null) {
                throw new DuplicateRuleError(duplicateId);
            }
        }

        const result = await client.query(
            `UPDATE alert_rules
             SET metric_name = $1,
                 operator = $2,
                 threshold = $3,
                 duration = $4,
                 window_minutes = $5,
                 min_requests = $6,
                 host_id = $7,
                 service_name = $8,
                 route = $9,
                 is_active = $10,
                 severity = $11
             WHERE id = $12 AND user_id = $13
             RETURNING *`,
            [
                value.metric_name,
                value.operator,
                value.threshold,
                value.duration,
                value.window_minutes,
                value.min_requests,
                value.host_id,
                value.service_name,
                value.route,
                Object.prototype.hasOwnProperty.call(body, 'is_active')
                    ? body.is_active
                    : existing.is_active,
                value.severity,
                id,
                req.user.id
            ]
        );

        if (!result.rows[0]) {
            return res.status(404).json({ error: 'APM alert rule not found' });
        }

        await client.query('COMMIT');
        inTransaction = false;

        return res.json(result.rows[0]);
    } catch (err) {
        if (err.code === 'DUPLICATE_RULE') {
            return res.status(409).json({
                error: err.message,
                existing_rule_id: err.existingRuleId
            });
        }

        console.error('Failed to update APM alert rule:', err);
        return res.status(500).json({ error: 'Failed to update alert rule' });
    } finally {
        if (inTransaction && client) {
            await client.query('ROLLBACK').catch(() => {});
        }
        if (client) client.release();
    }
};const deleteApmRule = async (req, res) => {
    try {
        const id = Number(req.params.id);

        if (!Number.isSafeInteger(id) || id < 1) {
            return res.status(400).json({ error: 'A valid rule id is required' });
        }

        // Only APM rules can be deleted here, and only the owner's.
        const result = await db.query(
            `DELETE FROM alert_rules
             WHERE id = $1
               AND user_id = $2
               AND metric_name = ANY($3::text[])
             RETURNING id`,
            [id, req.user.id, APM_METRICS]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Alert rule not found' });
        }

        res.json({ message: 'Alert rule deleted', id });
    } catch (err) {
        console.error('Failed to delete APM alert rule:', err);
        res.status(500).json({ error: 'Failed to delete alert rule' });
    }
};

module.exports = { postApmRule, putApmRule, deleteApmRule, validateApmRule };

