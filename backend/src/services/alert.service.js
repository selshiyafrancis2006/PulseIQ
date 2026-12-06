const pool = require('../config/db');
const { PERCENT_METRICS } = require('../config/metrics');
const {
    queueMetricChange,
    isUserMuted
} = require('./metricAlertNotification.service');
const {
    processAlertNotificationOutbox
} = require('./alertNotificationOutbox.service');

const {
    DuplicateRuleError,
    findDuplicateRule,
    identityChanged,
    lockUserRules
} = require('./alertRuleDuplicates.service');

const RULE_SEVERITIES = Object.freeze(['warning', 'critical']);

// A replayed sample older than this is history, not the current state of the
// host, so it must neither raise nor resolve an alert.
const MAX_SAMPLE_AGE_MS = (
    Number(process.env.METRIC_ALERT_MAX_SAMPLE_AGE_SECONDS) || 300
) * 1000;

function isStaleSample(metric, now = Date.now()) {
    const collected = new Date(metric.collected_at ?? metric.timestamp ?? NaN)
        .getTime();

    return Number.isFinite(collected) && now - collected > MAX_SAMPLE_AGE_MS;
}

// A critical rule always raises Critical. A warning rule on an upward
// condition still escalates when the value itself is very high.
function getAlertSeverity(metricName, value, operator = '>', ruleSeverity = 'warning') {
    if (ruleSeverity === 'critical') {
        return 'Critical';
    }

    // A high reading is not worse when the rule watches for low values.
    if (operator === '<' || operator === '<=') {
        return 'Warning';
    }

    const percentageMetrics = new Set(PERCENT_METRICS);

    if (percentageMetrics.has(metricName) && value >= 90) {
        return 'Critical';
    }

    // APM: a quarter of requests failing, or p95 latency of 5s or more.
    if (metricName === 'apm_error_rate' && value >= 25) {
        return 'Critical';
    }

    if (metricName === 'apm_p95_ms' && value >= 5000) {
        return 'Critical';
    }

    return 'Warning';
}


async function evaluateAlerts(metric, { recoveryOnly = false } = {}) {
    let committed = false;
    if (isStaleSample(metric)) {
        console.log(`Alert rules skipped for an old sample (host_id: ${metric.host_id})`);
        return;
    }

    let client;

    try {
        client = await pool.connect();
        await client.query('BEGIN');

        const rulesResult = await client.query(`
            SELECT ar.*, h.name AS host_name
            FROM alert_rules ar
            JOIN hosts h ON h.user_id = ar.user_id
            WHERE h.id = $1
              AND ar.is_active = true
              AND (ar.host_id IS NULL OR ar.host_id = $1)
            ORDER BY ar.id
            FOR UPDATE OF ar
        `, [metric.host_id]);

        for (const rule of rulesResult.rows) {
            const value = metric[rule.metric_name];

            if (value === undefined || value === null || !Number.isFinite(Number(value))) {
                continue;
            }

            let conditionMet = false;

            switch (rule.operator) {
                case '>':
                    conditionMet = value > rule.threshold;
                    break;
                case '<':
                    conditionMet = value < rule.threshold;
                    break;
                case '>=':
                    conditionMet = value >= rule.threshold;
                    break;
                case '<=':
                    conditionMet = value <= rule.threshold;
                    break;
                default:
                    continue;
            }

            await client.query(`
                INSERT INTO alert_rule_states (
                    host_id,
                    rule_id,
                    consecutive_breaches,
                    is_breaching,
                    updated_at
                )
                VALUES ($1, $2, 0, false, NOW())
                ON CONFLICT (host_id, rule_id) DO NOTHING
            `, [metric.host_id, rule.id]);

            const lockedState = await client.query(`
                SELECT consecutive_breaches, is_breaching, open_alert_id,
                       trigger_notified
                FROM alert_rule_states
                WHERE host_id = $1 AND rule_id = $2
                FOR UPDATE
            `, [metric.host_id, rule.id]);

            const state = lockedState.rows[0];

            if (conditionMet) {
                if (recoveryOnly) {
                    continue;
                }
                if (state.is_breaching) {
                    continue;
                }

                const count = state.consecutive_breaches + 1;

                if (count >= Math.max(1, rule.duration || 1)) {
                    const severity = getAlertSeverity(
                        rule.metric_name,
                        Number(value),
                        rule.operator,
                        rule.severity
                    );

                    const opened = await client.query(`
                        INSERT INTO alerts (
                            metric_name,
                            metric_value,
                            average_value,
                            severity,
                            host_id,
                            rule_id,
                            timestamp
                        )
                        VALUES ($1, $2, $3, $4, $5, $6, NOW())
                        RETURNING id
                    `, [
                        rule.metric_name,
                        Number(value),
                        rule.threshold,
                        severity,
                        metric.host_id,
                        rule.id
                    ]);

                    const muted = await isUserMuted(rule.user_id, client);
                    const notification = await queueMetricChange(client, {
                        kind: 'triggered',
                        userId: rule.user_id,
                        ruleId: rule.id,
                        hostId: metric.host_id,
                        hostName: rule.host_name,
                        metricName: rule.metric_name,
                        value: Number(value),
                        threshold: rule.threshold,
                        operator: rule.operator,
                        severity
                    }, {
                        hostName: rule.host_name,
                        muted,
                        triggerWasNotified: true
                    });

                    await client.query(`
                        UPDATE alert_rule_states
                        SET consecutive_breaches = 0,
                            is_breaching = true,
                            open_alert_id = $3,
                            trigger_notified = $4,
                            updated_at = NOW()
                        WHERE host_id = $1 AND rule_id = $2
                    `, [
                        metric.host_id,
                        rule.id,
                        opened.rows[0].id,
                        notification.triggerNotified
                    ]);

                    console.log(
                        `Alert triggered: ${rule.metric_name} (host_id: ${metric.host_id})`
                    );
                } else {
                    await client.query(`
                        UPDATE alert_rule_states
                        SET consecutive_breaches = $3,
                            updated_at = NOW()
                        WHERE host_id = $1 AND rule_id = $2
                    `, [metric.host_id, rule.id, count]);
                }
            } else {
                // The rule was breaching and is now back to normal.
                if (state.is_breaching) {
                    await client.query(`
                        UPDATE alerts
                        SET resolved_at = NOW()
                        WHERE id = $1 AND resolved_at IS NULL
                    `, [state.open_alert_id]);

                    const muted = await isUserMuted(rule.user_id, client);
                    await queueMetricChange(client, {
                        kind: 'recovered',
                        userId: rule.user_id,
                        ruleId: rule.id,
                        hostId: metric.host_id,
                        hostName: rule.host_name,
                        metricName: rule.metric_name,
                        value: Number(value),
                        threshold: rule.threshold,
                        operator: rule.operator,
                        severity: null
                    }, {
                        hostName: rule.host_name,
                        muted,
                        triggerWasNotified: state.trigger_notified !== false
                    });
                }

                await client.query(`
                    UPDATE alert_rule_states
                    SET consecutive_breaches = 0,
                        is_breaching = false,
                        open_alert_id = NULL,
                        trigger_notified = TRUE,
                        updated_at = NOW()
                    WHERE host_id = $1 AND rule_id = $2
                `, [metric.host_id, rule.id]);
            }
        }

        await client.query('COMMIT');
        committed = true;
    } catch (err) {
        if (client) {
            try {
                await client.query('ROLLBACK');
            } catch (rollbackError) {
                console.error('Alert engine rollback error:', rollbackError);
            }
        }

        console.error('Alert engine error:', err);
    } finally {
        if (client) {
            client.release();
        }
    }

    if (committed) {
        const delivery = processAlertNotificationOutbox();

        if (process.env.NODE_ENV === 'test') {
            await delivery;
        } else {
            void delivery;
        }
    }
}

async function fetchAlerts(hostId, userId, limit = 20, offset = 0) {
    const result = await pool.query(`
        SELECT a.*, h.name AS host_name
        FROM alerts a
        JOIN hosts h ON h.id = a.host_id
        WHERE h.user_id = $1
          AND ($2::int IS NULL OR h.id = $2)
        ORDER BY a.timestamp DESC, a.id DESC
        LIMIT $3 OFFSET $4
    `, [userId, hostId, limit, offset]);

    return result.rows.map(alert => ({
        id: alert.id,
        metric_name: alert.metric_name,
        current_value: alert.metric_value,
        threshold_value: alert.average_value,
        host_id: alert.host_id,
        host_name: alert.host_name,
        severity: alert.severity || getAlertSeverity(alert.metric_name, alert.metric_value),
        timestamp: alert.timestamp,
        acknowledged_at: alert.acknowledged_at,
        acknowledged_by: alert.acknowledged_by,
        rule_id: alert.rule_id ?? null,
        service_name: alert.service_name ?? null,
        route: alert.route ?? null,
        resolved_at: alert.resolved_at ?? null,
        process_name: alert.process_name ?? null,
        process_pid: alert.process_pid ?? null,
        process_started_at: alert.process_started_at ?? null
    }));
}

async function fetchAlertHistory(userId, filters = {}) {
    const {
        hostId = null,
        metric = null,
        status = null,
        severity = null,
        limit = 20,
        offset = 0
    } = filters;

    const baseParams = [userId, hostId, metric];
    const baseWhere = `
        h.user_id = $1
        AND ($2::int IS NULL OR h.id = $2)
        AND ($3::text IS NULL OR a.metric_name = $3)
    `;

    const filteredParams = [...baseParams];
    let filteredWhere = baseWhere;

    if (status !== null) {
        filteredParams.push(status === 'active');
        filteredWhere += ` AND (a.resolved_at IS NULL) = $${filteredParams.length}`;
    }

    if (severity !== null) {
        filteredParams.push(severity);
        filteredWhere += ` AND LOWER(a.severity) = $${filteredParams.length}`;
    }

    const pageParams = [...filteredParams, limit, offset];

    const [
        alertsResult,
        totalResult,
        countsResult,
        hostsResult,
        metricsResult
    ] = await Promise.all([
        pool.query(`
            SELECT a.*, h.name AS host_name
            FROM alerts a
            JOIN hosts h ON h.id = a.host_id
            WHERE ${filteredWhere}
            ORDER BY a.timestamp DESC, a.id DESC
            LIMIT $${pageParams.length - 1}
            OFFSET $${pageParams.length}
        `, pageParams),

        pool.query(`
            SELECT COUNT(*)::int AS total
            FROM alerts a
            JOIN hosts h ON h.id = a.host_id
            WHERE ${filteredWhere}
        `, filteredParams),

        pool.query(`
            SELECT
                COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE a.resolved_at IS NULL)::int AS active,
                COUNT(*) FILTER (WHERE LOWER(a.severity) = 'warning')::int AS warning,
                COUNT(*) FILTER (WHERE LOWER(a.severity) = 'critical')::int AS critical
            FROM alerts a
            JOIN hosts h ON h.id = a.host_id
            WHERE ${baseWhere}
        `, baseParams),

        pool.query(`
            SELECT DISTINCT h.id, h.name
            FROM alerts a
            JOIN hosts h ON h.id = a.host_id
            WHERE h.user_id = $1
            ORDER BY h.name ASC, h.id ASC
        `, [userId]),

        pool.query(`
            SELECT DISTINCT a.metric_name
            FROM alerts a
            JOIN hosts h ON h.id = a.host_id
            WHERE h.user_id = $1
              AND a.metric_name IS NOT NULL
            ORDER BY a.metric_name ASC
        `, [userId])
    ]);

    return {
        alerts: alertsResult.rows.map(alert => ({
            id: alert.id,
            metric_name: alert.metric_name,
            host_id: alert.host_id,
            host_name: alert.host_name,
            current_value: alert.metric_value,
            threshold_value: alert.average_value,
            severity: alert.severity || getAlertSeverity(alert.metric_name, alert.metric_value),
            timestamp: alert.timestamp,
            acknowledged_at: alert.acknowledged_at,
            acknowledged_by: alert.acknowledged_by,
            rule_id: alert.rule_id ?? null,
            service_name: alert.service_name ?? null,
            route: alert.route ?? null,
            resolved_at: alert.resolved_at ?? null,
            status: alert.resolved_at === null ? 'active' : 'resolved',
            process_name: alert.process_name ?? null,
            process_pid: alert.process_pid ?? null,
            process_started_at: alert.process_started_at ?? null
        })),
        total: totalResult.rows[0].total,
        limit,
        offset,
        counts: countsResult.rows[0],
        available: {
            hosts: hostsResult.rows,
            metrics: metricsResult.rows.map(row => row.metric_name)
        }
    };
}
async function acknowledgeAlert(alertId, userId) {
    const result = await pool.query(`
        UPDATE alerts a
        SET acknowledged_at = COALESCE(a.acknowledged_at, NOW()),
            acknowledged_by = COALESCE(a.acknowledged_by, $2)
        FROM hosts h
        WHERE a.id = $1
          AND a.host_id = h.id
          AND h.user_id = $2
        RETURNING
            a.id,
            a.acknowledged_at,
            a.acknowledged_by
    `, [alertId, userId]);

    return result.rows[0] || null;
}

async function fetchRules(userId) {
    const result = await pool.query(
        `SELECT
            ar.*,
            h.name AS host_name,
            COALESCE((
                SELECT json_agg(
                    json_build_object(
                        'host_id', firing_host.id,
                        'host_name', firing_host.name
                    )
                    ORDER BY firing_host.name, firing_host.id
                )
                FROM alert_rule_states ars
                JOIN hosts firing_host ON firing_host.id = ars.host_id
                WHERE ars.rule_id = ar.id
                  AND ars.is_breaching = true
            ), '[]'::json) AS firing
         FROM alert_rules ar
         LEFT JOIN hosts h ON h.id = ar.host_id
         WHERE ar.user_id = $1
         ORDER BY ar.id ASC`,
        [userId]
    );

    return result.rows;
}

async function createRule(userId, rule) {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');
        await lockUserRules(client, userId);

        if (rule.host_id !== null) {
            const hostResult = await client.query(
                `SELECT id FROM hosts WHERE id = $1 AND user_id = $2`,
                [rule.host_id, userId]
            );

            if (hostResult.rows.length === 0) {
                await client.query('ROLLBACK');
                return null;
            }
        }

        const duplicateId = await findDuplicateRule(
            client,
            userId,
            rule
        );

        if (duplicateId !== null) {
            throw new DuplicateRuleError(duplicateId);
        }

        const result = await client.query(`
            INSERT INTO alert_rules (
                user_id,
                host_id,
                metric_name,
                operator,
                threshold,
                duration,
                is_active,
                severity
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            RETURNING *
        `, [
            userId,
            rule.host_id,
            rule.metric_name,
            rule.operator,
            rule.threshold,
            rule.duration,
            rule.is_active,
            rule.severity
        ]);

        await client.query('COMMIT');
        return result.rows[0] || null;
    } catch (err) {
        try {
            await client.query('ROLLBACK');
        } catch (rollbackError) {
            console.error('Failed to roll back alert rule creation:', rollbackError);
        }

        throw err;
    } finally {
        client.release();
    }
}

async function updateRule(id, userId, updates) {
    const allowedFields = [
        'metric_name',
        'operator',
        'threshold',
        'duration',
        'is_active',
        'host_id',
        'severity'
    ];

    const fields = allowedFields.filter(
        field => Object.prototype.hasOwnProperty.call(updates, field)
    );

    if (fields.length === 0) {
        return null;
    }

    const client = await pool.connect();

    try {
        await client.query('BEGIN');
        await lockUserRules(client, userId);

        const existingResult = await client.query(
            `SELECT *
             FROM alert_rules
             WHERE id = $1 AND user_id = $2
             FOR UPDATE`,
            [id, userId]
        );

        const existing = existingResult.rows[0];

        if (!existing) {
            await client.query('ROLLBACK');
            return null;
        }

        const merged = { ...existing, ...updates };

        if (merged.host_id !== null && merged.host_id !== undefined) {
            const hostResult = await client.query(
                `SELECT id FROM hosts WHERE id = $1 AND user_id = $2`,
                [merged.host_id, userId]
            );

            if (hostResult.rows.length === 0) {
                await client.query('ROLLBACK');
                return null;
            }
        }

        if (identityChanged(existing, merged)) {
            const duplicateId = await findDuplicateRule(
                client,
                userId,
                merged,
                id
            );

            if (duplicateId !== null) {
                throw new DuplicateRuleError(duplicateId);
            }
        }

        const values = fields.map(field => updates[field]);
        const assignments = fields.map(
            (field, index) => `${field} = $${index + 1}`
        );

        values.push(id, userId);

        const result = await client.query(`
            UPDATE alert_rules
            SET ${assignments.join(', ')}
            WHERE id = $${values.length - 1}
              AND user_id = $${values.length}
            RETURNING *
        `, values);

        await client.query('COMMIT');
        return result.rows[0] || null;
    } catch (err) {
        try {
            await client.query('ROLLBACK');
        } catch (rollbackError) {
            console.error('Failed to roll back alert rule update:', rollbackError);
        }

        throw err;
    } finally {
        client.release();
    }
}
async function deleteRule(id, userId) {
    const result = await pool.query(`
        DELETE FROM alert_rules
        WHERE id = $1 AND user_id = $2
        RETURNING id
    `, [id, userId]);

    return result.rows[0] || null;
}

module.exports = {
    RULE_SEVERITIES,
    isStaleSample,
    getAlertSeverity,
    evaluateAlerts,
    fetchAlerts,
    fetchAlertHistory,
    acknowledgeAlert,
    fetchRules,
    createRule,
    updateRule,
    deleteRule
};