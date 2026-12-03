const pool = require('../config/db');
const { notifyUser } = require('./notification.service');
const { isUserMuted } = require('./metricAlertNotification.service');
const { buildProcessAlertEvent } = require('./processAlertEvents');

const MAX_PROCESS_RULES = 100;
const VALID_METRICS = new Set(['cpu', 'memory_mb']);
const VALID_OPERATORS = new Set(['>', '>=', '<', '<=']);

function validateProcessRule(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        return 'A valid rule object is required';
    }

    if (typeof input.process_name !== 'string' ||
        !input.process_name.trim() ||
        input.process_name.trim().length > 255) {
        return 'A valid process name is required';
    }

    if (!VALID_METRICS.has(input.metric_name)) {
        return 'Metric must be cpu or memory_mb';
    }

    if (!VALID_OPERATORS.has(input.operator)) {
        return 'Operator must be >, >=, <, or <=';
    }

    if (
        input.threshold === null ||
        input.threshold === undefined ||
        (typeof input.threshold === 'string' && !input.threshold.trim())
    ) {
        return 'Threshold must be a finite non-negative number';
    }

    const threshold = Number(input.threshold);
    if (!Number.isFinite(threshold) || threshold < 0) {
        return 'Threshold must be a finite non-negative number';
    }

    if (
        input.duration === null ||
        (typeof input.duration === 'string' && !input.duration.trim())
    ) {
        return 'Duration must be an integer between 1 and 120';
    }

    const duration = input.duration === undefined ? 1 : Number(input.duration);
    if (!Number.isInteger(duration) || duration < 1 || duration > 120) {
        return 'Duration must be an integer between 1 and 120';
    }

    if (input.host_id !== undefined && input.host_id !== null) {
        if (
            (typeof input.host_id === 'string' && !input.host_id.trim()) ||
            !Number.isSafeInteger(Number(input.host_id)) ||
            Number(input.host_id) < 1
        ) {
            return 'Host id must be a positive integer or null';
        }
    }

    if (input.is_active !== undefined && typeof input.is_active !== 'boolean') {
        return 'is_active must be a boolean';
    }

    return null;
}
function matchesCondition(value, operator, threshold) {
    switch (operator) {
        case '>': return value > threshold;
        case '>=': return value >= threshold;
        case '<': return value < threshold;
        case '<=': return value <= threshold;
        default: return false;
    }
}

function getProcessSeverity(metricName, value) {
    return metricName === 'cpu' && value >= 90 ? 'Critical' : 'Warning';
}

async function fetchProcessRules(userId) {
    const result = await pool.query(`
        SELECT r.*, h.name AS host_name
        FROM watched_process_rules r
        LEFT JOIN hosts h ON h.id = r.host_id
        WHERE r.user_id = $1
        ORDER BY r.created_at DESC, r.id DESC
    `, [userId]);

    return result.rows;
}

async function createProcessRule(userId, input) {
    const validationError = validateProcessRule(input);
    if (validationError) {
        const error = new Error(validationError);
        error.status = 400;
        throw error;
    }

    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        if (input.host_id != null) {
            const host = await client.query(
                'SELECT id FROM hosts WHERE id = $1 AND user_id = $2 FOR SHARE',
                [Number(input.host_id), userId]
            );

            if (!host.rows.length) {
                const error = new Error('Host not found or not owned by this user');
                error.status = 404;
                throw error;
            }
        }

        const count = await client.query(
            'SELECT COUNT(*)::int AS count FROM watched_process_rules WHERE user_id = $1',
            [userId]
        );

        if (count.rows[0].count >= MAX_PROCESS_RULES) {
            const error = new Error(`Maximum of ${MAX_PROCESS_RULES} watched process rules reached`);
            error.status = 409;
            throw error;
        }

        const result = await client.query(`
            INSERT INTO watched_process_rules (
                user_id, host_id, process_name, metric_name,
                operator, threshold, duration, is_active
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            RETURNING *
        `, [
            userId,
            input.host_id == null ? null : Number(input.host_id),
            input.process_name.trim(),
            input.metric_name,
            input.operator,
            Number(input.threshold),
            input.duration === undefined ? 1 : Number(input.duration),
            input.is_active === undefined ? true : input.is_active
        ]);

        await client.query('COMMIT');
        return result.rows[0];
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

async function updateProcessRule(id, userId, input) {
    const ruleId = Number(id);

    if (!Number.isSafeInteger(ruleId) || ruleId < 1) {
        const error = new Error('Invalid process rule id');
        error.status = 400;
        throw error;
    }

    const allowedFields = new Set([
        'process_name',
        'metric_name',
        'operator',
        'threshold',
        'duration',
        'host_id',
        'is_active'
    ]);

    if (
        !input ||
        typeof input !== 'object' ||
        Array.isArray(input)
    ) {
        const error = new Error('A valid update object is required');
        error.status = 400;
        throw error;
    }

    const fields = Object.keys(input);

    if (fields.length === 0) {
        const error = new Error('At least one update field is required');
        error.status = 400;
        throw error;
    }

    const unknownFields = fields.filter(field => !allowedFields.has(field));

    if (unknownFields.length > 0) {
        const error = new Error(
            `Unsupported update field: ${unknownFields.join(', ')}`
        );
        error.status = 400;
        throw error;
    }

    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const existingResult = await client.query(`
            SELECT *
            FROM watched_process_rules
            WHERE id = $1 AND user_id = $2
            FOR UPDATE
        `, [ruleId, userId]);

        const existing = existingResult.rows[0];

        if (!existing) {
            await client.query('ROLLBACK');
            return null;
        }

        const merged = { ...existing, ...input };
        const validationError = validateProcessRule(merged);

        if (validationError) {
            const error = new Error(validationError);
            error.status = 400;
            throw error;
        }

        if (merged.host_id != null) {
            const host = await client.query(
                `SELECT id FROM hosts
                 WHERE id = $1 AND user_id = $2
                 FOR SHARE`,
                [Number(merged.host_id), userId]
            );

            if (!host.rows.length) {
                const error = new Error(
                    'Host not found or not owned by this user'
                );
                error.status = 404;
                throw error;
            }
        }

        const changedIdentity =
            Number(merged.host_id ?? 0) !== Number(existing.host_id ?? 0) ||
            merged.process_name.trim().toLowerCase() !==
                existing.process_name.toLowerCase() ||
            merged.metric_name !== existing.metric_name ||
            merged.operator !== existing.operator ||
            Number(merged.threshold) !== Number(existing.threshold) ||
            Number(merged.duration) !== Number(existing.duration) ||
            merged.is_active !== existing.is_active;

        const result = await client.query(`
            UPDATE watched_process_rules
            SET host_id = $1,
                process_name = $2,
                metric_name = $3,
                operator = $4,
                threshold = $5,
                duration = $6,
                is_active = $7,
                updated_at = NOW()
            WHERE id = $8 AND user_id = $9
            RETURNING *
        `, [
            merged.host_id == null ? null : Number(merged.host_id),
            merged.process_name.trim(),
            merged.metric_name,
            merged.operator,
            Number(merged.threshold),
            Number(merged.duration),
            merged.is_active,
            ruleId,
            userId
        ]);

        if (changedIdentity) {
            await client.query(
                'DELETE FROM process_alert_rule_states WHERE rule_id = $1',
                [ruleId]
            );
        }

        await client.query('COMMIT');

        return result.rows[0] || null;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}
async function deleteProcessRule(id, userId) {
    const result = await pool.query(`
        DELETE FROM watched_process_rules
        WHERE id = $1 AND user_id = $2
        RETURNING id
    `, [id, userId]);

    return result.rows[0] || null;
}

async function evaluateWatchedProcesses(hostId, processes) {
    if (!Array.isArray(processes) || processes.length === 0) return;

    const changes = [];
    let client;

    try {
        client = await pool.connect();
        await client.query('BEGIN');

        const rulesResult = await client.query(`
            SELECT r.*, h.user_id
            FROM watched_process_rules r
            JOIN hosts h ON h.user_id = r.user_id
            WHERE r.is_active = TRUE
              AND (r.host_id IS NULL OR r.host_id = $1)
              AND h.id = $1
            ORDER BY r.id
            FOR UPDATE OF r
        `, [hostId]);

        for (const rule of rulesResult.rows) {
            const matchingProcesses = processes.filter(process =>
                typeof process.name === 'string' &&
                process.name.toLowerCase() === rule.process_name.toLowerCase()
            );

            // Do not resolve state for processes missing from this snapshot:
            // agent snapshots may contain only the top 50 processes.
            for (const process of matchingProcesses) {
                const pid = Number(process.pid);
                const value = Number(
                    rule.metric_name === 'cpu' ? process.cpu : process.memory_mb
                );

                if (!Number.isSafeInteger(pid) || pid < 0 || !Number.isFinite(value)) {
                    continue;
                }

                const startedAt = process.started_at || null;
                const breached = matchesCondition(value, rule.operator, Number(rule.threshold));

                await client.query(`
                    INSERT INTO process_alert_rule_states (
                        host_id, rule_id, pid, started_at,
                        consecutive_breaches, is_breaching, updated_at
                    )
                    VALUES ($1, $2, $3, $4, 0, FALSE, NOW())
                    ON CONFLICT ON CONSTRAINT process_alert_rule_states_identity
                    DO NOTHING
                `, [hostId, rule.id, pid, startedAt]);

                const stateResult = await client.query(`
                    SELECT *
                    FROM process_alert_rule_states
                    WHERE host_id = $1
                      AND rule_id = $2
                      AND pid = $3
                      AND started_at IS NOT DISTINCT FROM $4::timestamptz
                    FOR UPDATE
                `, [hostId, rule.id, pid, startedAt]);

                const state = stateResult.rows[0];
                if (!state) continue;

                if (breached) {
                    if (state.is_breaching) {
                        await client.query(`
                            UPDATE process_alert_rule_states
                            SET last_value = $5, updated_at = NOW()
                            WHERE host_id = $1 AND rule_id = $2
                              AND pid = $3
                              AND started_at IS NOT DISTINCT FROM $4::timestamptz
                        `, [hostId, rule.id, pid, startedAt, value]);
                        continue;
                    }

                    const count = Number(state.consecutive_breaches) + 1;

                    if (count < Number(rule.duration)) {
                        await client.query(`
                            UPDATE process_alert_rule_states
                            SET consecutive_breaches = $5,
                                last_value = $6,
                                updated_at = NOW()
                            WHERE host_id = $1 AND rule_id = $2
                              AND pid = $3
                              AND started_at IS NOT DISTINCT FROM $4::timestamptz
                        `, [hostId, rule.id, pid, startedAt, count, value]);
                        continue;
                    }

                    const severity = getProcessSeverity(rule.metric_name, value);
                    const alertResult = await client.query(`
                        INSERT INTO alerts (
                            metric_name, metric_value, average_value,
                            severity, host_id, timestamp, rule_id,
                            process_name, process_pid, process_started_at
                        )
                        VALUES ($1, $2, $3, $4, $5, NOW(), $6, $7, $8, $9)
                        RETURNING id
                    `, [
                        `process_${rule.metric_name}`,
                        value,
                        Number(rule.threshold),
                        severity,
                        hostId,
                        Number(rule.id),
                        rule.process_name,
                        pid,
                        startedAt
                    ]);

                    await client.query(`
                        UPDATE process_alert_rule_states
                        SET consecutive_breaches = 0,
                            is_breaching = TRUE,
                            last_value = $5,
                            open_alert_id = $6,
                            updated_at = NOW()
                        WHERE host_id = $1 AND rule_id = $2
                          AND pid = $3
                          AND started_at IS NOT DISTINCT FROM $4::timestamptz
                    `, [hostId, rule.id, pid, startedAt, value, alertResult.rows[0].id]);

                    changes.push({
                        kind: 'triggered',
                        userId: rule.user_id,
                        hostId,
                        processName: rule.process_name,
                        pid,
                        startedAt,
                        metricName: rule.metric_name,
                        value,
                        threshold: Number(rule.threshold),
                        operator: rule.operator,
                        severity
                    });
                } else {
                    if (state.is_breaching) {
                        if (state.open_alert_id != null) {
                            await client.query(`
                                UPDATE alerts
                                SET resolved_at = NOW()
                                WHERE id = $1 AND resolved_at IS NULL
                            `, [state.open_alert_id]);
                        }

                        changes.push({
                            kind: 'recovered',
                            userId: rule.user_id,
                            hostId,
                            processName: rule.process_name,
                            pid,
                            startedAt,
                            metricName: rule.metric_name,
                            value,
                            threshold: Number(rule.threshold),
                            operator: rule.operator
                        });
                    }

                    await client.query(`
                        UPDATE process_alert_rule_states
                        SET consecutive_breaches = 0,
                            is_breaching = FALSE,
                            last_value = $5,
                            open_alert_id = NULL,
                            updated_at = NOW()
                        WHERE host_id = $1 AND rule_id = $2
                          AND pid = $3
                          AND started_at IS NOT DISTINCT FROM $4::timestamptz
                    `, [hostId, rule.id, pid, startedAt, value]);
                }
            }
        }

        await client.query('COMMIT');
    } catch (error) {
        if (client) {
            await client.query('ROLLBACK').catch(() => {});
        }
        console.error('Watched process evaluation failed:', error);
        return;
    } finally {
        if (client) client.release();
    }

    // Notifications happen after commit and never block process ingestion.
    for (const change of changes) {
        try {
            if (await isUserMuted(change.userId)) continue;

            const hostResult = await pool.query(
                'SELECT name FROM hosts WHERE id = $1',
                [change.hostId]
            );

            const event = buildProcessAlertEvent(
                change,
                hostResult.rows[0]?.name || `Host ${change.hostId}`
            );

            const task = notifyUser(change.userId, event);
            if (process.env.NODE_ENV === 'test') {
                await task;
            } else {
                task.catch(error =>
                    console.error('Process alert notification failed:', error.message)
                );
            }
        } catch (error) {
            console.error('Process alert notification failed:', error.message);
        }
    }
}

module.exports = {
    MAX_PROCESS_RULES,
    validateProcessRule,
    fetchProcessRules,
    createProcessRule,
    updateProcessRule,
    deleteProcessRule,
    evaluateWatchedProcesses
};