const pool = require('../config/db');
const { notifyUser } = require('./notification.service');
const { isUserMuted } = require('./metricAlertNotification.service');
const { buildProcessAlertEvent } = require('./processAlertEvents');

const MAX_PROCESS_RULES = 100;
const VALID_METRICS = new Set(['cpu', 'memory_mb']);
const VALID_OPERATORS = new Set(['>', '>=', '<', '<=']);
// Keep in sync with START_TOLERANCE_MS in the agent's process-snapshot.js.
const START_TOLERANCE_MS = 2000;
// A longer silence than this many report intervals breaks a breach streak.
const MAX_MISSED_INTERVALS = 2.5;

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
            Number(input.host_id) < 1 || Number(input.host_id) > 2147483647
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

// Closes every open alert of a rule that no longer applies as it was.
async function resolveRuleAlerts(client, ruleId, userId) {
    await client.query(`
        UPDATE alerts
        SET resolved_at = NOW()
        WHERE rule_id = $1
          AND process_pid IS NOT NULL
          AND resolved_at IS NULL
          AND host_id IN (SELECT id FROM hosts WHERE user_id = $2)
    `, [ruleId, userId]);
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

    if (!Number.isSafeInteger(ruleId) || ruleId < 1 || ruleId > 2147483647) {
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
            await resolveRuleAlerts(client, ruleId, userId);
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
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        // Lock first, so an evaluation in progress cannot open a new alert
        // between resolving the alerts and deleting the rule.
        const existing = await client.query(`
            SELECT id FROM watched_process_rules
            WHERE id = $1 AND user_id = $2
            FOR UPDATE
        `, [id, userId]);

        if (!existing.rows.length) {
            await client.query('ROLLBACK');
            return null;
        }

        await resolveRuleAlerts(client, existing.rows[0].id, userId);
        await client.query(
            'DELETE FROM watched_process_rules WHERE id = $1',
            [existing.rows[0].id]
        );
        await client.query('COMMIT');

        return existing.rows[0];
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

// The process names the active rules of this host's owner watch on it.
async function getWatchedNames(hostId) {
    const result = await pool.query(`
        SELECT DISTINCT ON (lower(r.process_name)) r.process_name
        FROM watched_process_rules r
        JOIN hosts h ON h.user_id = r.user_id
        WHERE h.id = $1
          AND r.is_active = TRUE
          AND (r.host_id IS NULL OR r.host_id = $1)
        ORDER BY lower(r.process_name), r.id
    `, [hostId]);

    return result.rows.map(row => row.process_name);
}

function isSameStart(first, second) {
    if (!first || !second) return !first && !second;

    return Math.abs(new Date(first) - new Date(second)) <= START_TOLERANCE_MS;
}

async function resolveAlert(client, alertId) {
    if (alertId == null) return;

    await client.query(
        'UPDATE alerts SET resolved_at = NOW() WHERE id = $1 AND resolved_at IS NULL',
        [alertId]
    );
}

// A delayed notice is pointless if the alert was closed or already
// acknowledged by hand in the meantime.
async function isAlertAwaitingNotice(client, alertId) {
    if (alertId == null) return false;

    const result = await client.query(
        `SELECT 1 FROM alerts
         WHERE id = $1 AND resolved_at IS NULL AND acknowledged_at IS NULL`,
        [alertId]
    );

    return result.rows.length > 0;
}

const deleteState = (client, stateId) =>
    client.query('DELETE FROM process_alert_rule_states WHERE id = $1', [stateId]);

function buildChange(kind, rule, hostId, pid, startedAt, value, extra = {}) {
    return {
        kind,
        userId: rule.user_id,
        hostId,
        processName: rule.process_name,
        pid,
        startedAt,
        metricName: rule.metric_name,
        value,
        threshold: Number(rule.threshold),
        operator: rule.operator,
        ...extra
    };
}

// `processes` is the busiest-process list. `watched` holds every process of the
// names in `watchedNames`, so for those names absence means "not running".
async function evaluateWatchedProcesses(hostId, processes, {
    watched = [],
    watchedNames = [],
    events = [],
    intervalMs = null
} = {}) {
    const byPid = new Map();

    for (const entry of [...(Array.isArray(processes) ? processes : []), ...watched]) {
        byPid.set(Number(entry.pid), entry);
    }

    const reported = [...byPid.values()];
    const covered = new Set(watchedNames.map(name => name.toLowerCase()));
    const exits = events.filter(event => event.event_type === 'PROCESS_EXITED');
    const maxGapMs = intervalMs ? intervalMs * MAX_MISSED_INTERVALS : null;

    if (reported.length === 0 && covered.size === 0 && exits.length === 0) return;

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

        // Every rule here belongs to the host's owner.
        const muted = rulesResult.rows.length > 0 &&
            await isUserMuted(rulesResult.rows[0].user_id, client, hostId);

        for (const rule of rulesResult.rows) {
            const ruleName = rule.process_name.toLowerCase();
            const matchingProcesses = reported.filter(process =>
                typeof process.name === 'string' &&
                process.name.toLowerCase() === ruleName
            );

            const stateResult = await client.query(`
                SELECT s.*,
                       EXTRACT(EPOCH FROM (NOW() - s.updated_at)) * 1000 AS age_ms
                FROM process_alert_rule_states s
                WHERE s.host_id = $1 AND s.rule_id = $2
                ORDER BY s.is_breaching DESC, s.updated_at DESC, s.id DESC
                FOR UPDATE
            `, [hostId, rule.id]);

            const unmatched = new Set(stateResult.rows);

            for (const process of matchingProcesses) {
                const pid = Number(process.pid);
                const value = Number(
                    rule.metric_name === 'cpu' ? process.cpu : process.memory_mb
                );

                if (!Number.isSafeInteger(pid) || pid < 0 || !Number.isFinite(value)) {
                    continue;
                }

                const startedAt = process.started_at || null;
                const matches = [...unmatched].filter(state =>
                    Number(state.pid) === pid &&
                    isSameStart(state.started_at, startedAt)
                );
                let [state] = matches;

                // Extra states are duplicates left by start-time drift.
                for (const duplicate of matches) {
                    unmatched.delete(duplicate);

                    if (duplicate !== state) {
                        await resolveAlert(client, duplicate.open_alert_id);
                        await deleteState(client, duplicate.id);
                    }
                }

                if (!state) {
                    const inserted = await client.query(`
                        INSERT INTO process_alert_rule_states (
                            host_id, rule_id, pid, started_at
                        )
                        VALUES ($1, $2, $3, $4)
                        RETURNING *, 0 AS age_ms
                    `, [hostId, rule.id, pid, startedAt]);

                    state = inserted.rows[0];
                }

                const breached = matchesCondition(value, rule.operator, Number(rule.threshold));
                let isBreaching = state.is_breaching;
                let openAlertId = state.open_alert_id;
                // FALSE while the open alert has not been announced, because
                // it started during a maintenance window.
                let notified = state.trigger_notified !== false;
                let count = 0;

                if (breached && !isBreaching) {
                    const stale = maxGapMs !== null && Number(state.age_ms) > maxGapMs;

                    count = (stale ? 0 : Number(state.consecutive_breaches)) + 1;

                    if (count >= Number(rule.duration)) {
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

                        isBreaching = true;
                        openAlertId = alertResult.rows[0].id;
                        count = 0;
                        notified = !muted;

                        if (!muted) {
                            changes.push(buildChange(
                                'triggered', rule, hostId, pid, startedAt, value, { severity }
                            ));
                        }
                    }
                } else if (breached && !notified && !muted) {
                    // The window is over and the breach is still going on.
                    if (await isAlertAwaitingNotice(client, openAlertId)) {
                        changes.push(buildChange(
                            'triggered', rule, hostId, pid, startedAt, value, {
                                severity: getProcessSeverity(rule.metric_name, value),
                                delayed: true
                            }
                        ));
                        notified = true;
                    }

                } else if (!breached && isBreaching) {
                    await resolveAlert(client, openAlertId);
                    isBreaching = false;
                    openAlertId = null;

                    // No recovery message for an alert nobody heard about.
                    if (notified && !muted) {
                        changes.push(buildChange('recovered', rule, hostId, pid, startedAt, value));
                    }

                    notified = true;
                }

                // The stored start time is not changed, so it cannot creep.
                await client.query(`
                    UPDATE process_alert_rule_states
                    SET consecutive_breaches = $2,
                        is_breaching = $3,
                        open_alert_id = $4,
                        last_value = $5,
                        trigger_notified = $6,
                        updated_at = NOW()
                    WHERE id = $1
                `, [state.id, count, isBreaching, openAlertId, value, notified]);
            }

            // What is left was not in this report.
            for (const state of unmatched) {
                const pid = Number(state.pid);
                const exited =
                    covered.has(ruleName) ||
                    // the PID now belongs to a process with another start time
                    byPid.has(pid) && !isSameStart(state.started_at, byPid.get(pid).started_at) ||
                    exits.some(event =>
                        event.pid === pid &&
                        isSameStart(state.started_at, event.started_at)
                    );

                if (exited) {
                    if (state.is_breaching) {
                        await resolveAlert(client, state.open_alert_id);

                        if (state.trigger_notified !== false && !muted) {
                            changes.push(buildChange(
                                'recovered', rule, hostId, pid,
                                state.started_at?.toISOString() ?? null,
                                state.last_value, { reason: 'exited' }
                            ));
                        }
                    }

                    await deleteState(client, state.id);
                } else if (!state.is_breaching) {
                    // Not seen, so the next breach is not consecutive.
                    await client.query(
                        'UPDATE process_alert_rule_states SET consecutive_breaches = 0 WHERE id = $1',
                        [state.id]
                    );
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
    getWatchedNames,
    evaluateWatchedProcesses
};
