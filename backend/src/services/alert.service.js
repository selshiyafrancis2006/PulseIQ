const pool = require('../config/db');
const {
    initialState,
    step,
    thresholdFor
} = require('./alertRuleEngine');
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
const { assertRuleLimit } = require('./alertRuleLimit.service');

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

// Fallback label for a stored alert that has no severity of its own. New
// alerts always carry the severity chosen by their rule's thresholds (see
// alertRuleEngine.js); nothing is hardcoded per metric any more.
function getAlertSeverity(metricName, value, operator = '>', ruleSeverity = 'warning') {
    if (ruleSeverity === 'critical') {
        return 'Critical';
    }

    // A high reading is not worse when the rule watches for low values.
    if (operator === '<' || operator === '<=') {
        return 'Warning';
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

// When the sample was collected, falling back to now. Duration is measured on
// this clock, so a flushed queue of old samples cannot fake a long breach.
function sampleTimeMs(metric, now = Date.now()) {
    const parsed = new Date(metric.collected_at ?? metric.timestamp ?? NaN)
        .getTime();

    return Number.isFinite(parsed) ? parsed : now;
}

const toMs = (value) => (value == null ? null : new Date(value).getTime());
const toDate = (ms) => (ms == null ? null : new Date(ms));
const severityLabel = (level) => (level === 'critical' ? 'Critical' : 'Warning');

async function evaluateAlerts(metric, { recoveryOnly = false } = {}) {
    let committed = false;
    if (isStaleSample(metric)) {
        console.log(`Alert rules skipped for an old sample (host_id: ${metric.host_id})`);
        return;
    }

    const atMs = sampleTimeMs(metric);
    let client;

    try {
        client = await pool.connect();
        await client.query('BEGIN');

        const rulesResult = await client.query(`
            SELECT ar.*,
                   h.name AS host_name,
                   CASE
                       WHEN ar.notification_routing = 'SELECTED' THEN COALESCE((
                           SELECT array_agg(c.channel_id ORDER BY c.channel_id)
                           FROM alert_rule_notification_channels c
                           WHERE c.rule_id = ar.id
                       ), ARRAY[]::int[])
                       ELSE NULL
                   END AS routed_channel_ids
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

            if (!['>', '<', '>=', '<='].includes(rule.operator)) {
                continue;
            }

            const numeric = Number(value);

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
                SELECT s.consecutive_breaches,
                       s.is_breaching,
                       s.open_alert_id,
                       s.trigger_notified,
                       s.breach_started_at,
                       s.last_breach_at,
                       s.last_notified_at,
                       a.severity AS open_severity,
                       a.acknowledged_at AS open_acknowledged_at,
                       a.timestamp AS opened_at
                FROM alert_rule_states s
                LEFT JOIN alerts a ON a.id = s.open_alert_id
                WHERE s.host_id = $1 AND s.rule_id = $2
                FOR UPDATE OF s
            `, [metric.host_id, rule.id]);

            const row = lockedState.rows[0];

            const before = {
                ...initialState(),
                is_breaching: row.is_breaching,
                consecutive_breaches: row.consecutive_breaches,
                breach_started_at: toMs(row.breach_started_at),
                last_breach_at: toMs(row.last_breach_at),
                severity: row.is_breaching
                    ? (String(row.open_severity || '').toLowerCase() === 'critical'
                        ? 'critical'
                        : 'warning')
                    : null
            };

            const { state: after, changed, event } = step(
                rule,
                before,
                numeric,
                atMs,
                { allowOpen: !recoveryOnly }
            );

            const change = {
                userId: rule.user_id,
                ruleId: rule.id,
                hostId: metric.host_id,
                hostName: rule.host_name,
                metricName: rule.metric_name,
                value: numeric,
                operator: rule.operator,
                channelIds: rule.routed_channel_ids
            };

            if (event?.type === 'trigger') {
                const severity = severityLabel(event.severity);
                const crossed = thresholdFor(rule, event.severity);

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
                    numeric,
                    crossed,
                    severity,
                    metric.host_id,
                    rule.id
                ]);

                const muted = await isUserMuted(rule.user_id, client);
                const notification = await queueMetricChange(client, {
                    ...change,
                    kind: 'triggered',
                    threshold: crossed,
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
                        breach_started_at = NULL,
                        last_breach_at = $3,
                        open_alert_id = $4,
                        trigger_notified = $5,
                        last_notified_at = CASE WHEN $5 THEN NOW() ELSE NULL END,
                        updated_at = NOW()
                    WHERE host_id = $1 AND rule_id = $2
                `, [
                    metric.host_id,
                    rule.id,
                    toDate(atMs),
                    opened.rows[0].id,
                    notification.triggerNotified
                ]);

                console.log(
                    `Alert triggered: ${rule.metric_name} (host_id: ${metric.host_id})`
                );
            } else if (event?.type === 'escalate') {
                const crossed = thresholdFor(rule, 'critical');

                if (row.open_alert_id) {
                    // An acknowledgement covers the warning only: the
                    // critical level needs a new one, and reminds until then.
                    await client.query(`
                        UPDATE alerts
                        SET severity = 'Critical',
                            acknowledged_at = NULL,
                            acknowledged_by = NULL,
                            metric_value = $2,
                            average_value = $3
                        WHERE id = $1 AND resolved_at IS NULL
                    `, [row.open_alert_id, numeric, crossed]);
                }

                const muted = await isUserMuted(rule.user_id, client);
                const notification = await queueMetricChange(client, {
                    ...change,
                    kind: 'triggered',
                    threshold: crossed,
                    severity: 'Critical',
                    escalated: true
                }, {
                    hostName: rule.host_name,
                    muted,
                    triggerWasNotified: true
                });

                await client.query(`
                    UPDATE alert_rule_states
                    SET trigger_notified = $3,
                        last_notified_at = CASE WHEN $4 THEN NOW() ELSE last_notified_at END,
                        updated_at = NOW()
                    WHERE host_id = $1 AND rule_id = $2
                `, [
                    metric.host_id,
                    rule.id,
                    row.trigger_notified !== false || notification.triggerNotified,
                    notification.queued
                ]);
            } else if (event?.type === 'recover') {
                await client.query(`
                    UPDATE alerts
                    SET resolved_at = NOW()
                    WHERE id = $1 AND resolved_at IS NULL
                `, [row.open_alert_id]);

                const muted = await isUserMuted(rule.user_id, client);
                await queueMetricChange(client, {
                    ...change,
                    kind: 'recovered',
                    threshold: rule.threshold,
                    severity: null
                }, {
                    hostName: rule.host_name,
                    muted,
                    triggerWasNotified: row.trigger_notified !== false
                });

                await client.query(`
                    UPDATE alert_rule_states
                    SET consecutive_breaches = 0,
                        is_breaching = false,
                        breach_started_at = NULL,
                        last_breach_at = NULL,
                        open_alert_id = NULL,
                        trigger_notified = TRUE,
                        last_notified_at = NULL,
                        updated_at = NOW()
                    WHERE host_id = $1 AND rule_id = $2
                `, [metric.host_id, rule.id]);
            } else {
                if (changed) {
                    await client.query(`
                        UPDATE alert_rule_states
                        SET consecutive_breaches = $3,
                            is_breaching = $4,
                            breach_started_at = $5,
                            last_breach_at = $6,
                            updated_at = NOW()
                        WHERE host_id = $1 AND rule_id = $2
                    `, [
                        metric.host_id,
                        rule.id,
                        after.consecutive_breaches,
                        after.is_breaching,
                        toDate(after.breach_started_at),
                        toDate(after.last_breach_at)
                    ]);
                }

                await sendReminderIfDue(client, {
                    rule,
                    row,
                    change,
                    severity: after.severity,
                    enabled: !recoveryOnly && after.is_breaching
                });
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

// While an alert stays open, repeats the notification every
// `renotify_minutes`. A reminder is skipped (not saved as suppressed) while a
// maintenance window mutes the user, and sent as soon as the window ends. If
// the original alert was muted, that first message goes out now as a normal
// alert, which also lets its recovery be announced. Acknowledging the alert
// stops its reminders.
async function sendReminderIfDue(client, { rule, row, change, severity, enabled }) {
    if (!enabled || !rule.renotify_minutes) return;

    if (row.open_acknowledged_at) return;

    const lastNotified = toMs(row.last_notified_at) ?? toMs(row.opened_at);

    if (lastNotified === null) return;

    const now = Date.now();

    if (now - lastNotified < Number(rule.renotify_minutes) * 60 * 1000) return;

    if (await isUserMuted(rule.user_id, client)) return;

    const level = severity === 'critical' ? 'critical' : 'warning';
    const crossed = thresholdFor(rule, level);
    const firstAnnouncement = row.trigger_notified === false;
    const openedMs = toMs(row.opened_at);

    const notification = await queueMetricChange(client, {
        ...change,
        kind: 'triggered',
        threshold: crossed,
        severity: severityLabel(level),
        reminder: !firstAnnouncement,
        firingSeconds: openedMs === null ? null : Math.round((now - openedMs) / 1000)
    }, {
        hostName: rule.host_name,
        muted: false,
        triggerWasNotified: true
    });

    await client.query(`
        UPDATE alert_rule_states
        SET last_notified_at = CASE WHEN $3 THEN NOW() ELSE last_notified_at END,
            trigger_notified = trigger_notified OR $3,
            updated_at = NOW()
        WHERE host_id = $1 AND rule_id = $2
    `, [change.hostId, rule.id, notification.queued]);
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
        kind: alert.kind || 'threshold',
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
    // A recovery closes the host_offline row (resolved_at), so the separate
    // host_recovered event is not listed or counted as an alert of its own.
    const baseWhere = `
        h.user_id = $1
        AND a.metric_name IS DISTINCT FROM 'host_recovered'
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
        countsResult
    ] = await Promise.all([
        pool.query(`
            SELECT a.*, h.name AS host_name, u.email AS acknowledged_by_email
            FROM alerts a
            JOIN hosts h ON h.id = a.host_id
            LEFT JOIN users u ON u.id = a.acknowledged_by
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
                COUNT(*) FILTER (WHERE a.resolved_at IS NOT NULL)::int AS resolved,
                COUNT(*) FILTER (WHERE LOWER(a.severity) = 'warning')::int AS warning,
                COUNT(*) FILTER (WHERE LOWER(a.severity) = 'critical')::int AS critical,
                COUNT(*) FILTER (WHERE LOWER(a.severity) = 'info')::int AS info
            FROM alerts a
            JOIN hosts h ON h.id = a.host_id
            WHERE ${baseWhere}
        `, baseParams),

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
            kind: alert.kind || 'threshold',
            timestamp: alert.timestamp,
            acknowledged_at: alert.acknowledged_at,
            acknowledged_by: alert.acknowledged_by,
            acknowledged_by_email: alert.acknowledged_by_email ?? null,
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
        counts: countsResult.rows[0]
    };
}

// The hosts and metrics that have alerts, for the filter menus. They change
// rarely, so the page asks once instead of with every refresh of the list.
async function fetchAlertFilterOptions(userId) {
    const [hostsResult, metricsResult] = await Promise.all([
        pool.query(`
            SELECT DISTINCT h.id, h.name
            FROM alerts a
            JOIN hosts h ON h.id = a.host_id
            WHERE h.user_id = $1
              AND a.metric_name IS DISTINCT FROM 'host_recovered'
            ORDER BY h.name ASC, h.id ASC
        `, [userId]),

        pool.query(`
            SELECT DISTINCT a.metric_name
            FROM alerts a
            JOIN hosts h ON h.id = a.host_id
            WHERE h.user_id = $1
              AND a.metric_name IS NOT NULL
              AND a.metric_name <> 'host_recovered'
            ORDER BY a.metric_name ASC
        `, [userId])
    ]);

    return {
        hosts: hostsResult.rows,
        metrics: metricsResult.rows.map(row => row.metric_name)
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
            a.acknowledged_by,
            (SELECT u.email FROM users u WHERE u.id = a.acknowledged_by)
                AS acknowledged_by_email
    `, [alertId, userId]);

    return result.rows[0] || null;
}

// A rule with its host name, the hosts it is firing on right now (a threshold
// alert or a "no data" alert) and the channels it is routed to.
const RULE_SELECT = `
    SELECT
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
              AND (ars.is_breaching = true OR ars.no_data_alert_id IS NOT NULL)
        ), '[]'::json) AS firing,
        COALESCE((
            SELECT json_agg(c.channel_id ORDER BY c.channel_id)
            FROM alert_rule_notification_channels c
            WHERE c.rule_id = ar.id
        ), '[]'::json) AS channel_ids
    FROM alert_rules ar
    LEFT JOIN hosts h ON h.id = ar.host_id
`;

async function fetchRules(userId) {
    const result = await pool.query(
        `${RULE_SELECT} WHERE ar.user_id = $1 ORDER BY ar.id ASC`,
        [userId]
    );

    return result.rows;
}

async function fetchRule(db, id, userId) {
    const result = await db.query(
        `${RULE_SELECT} WHERE ar.id = $1 AND ar.user_id = $2`,
        [id, userId]
    );

    return result.rows[0] || null;
}

// A rule that cannot be saved because of what it refers to (not because of
// its shape, which the controller checks). The controller answers 400.
class InvalidRuleError extends Error {
    constructor(message) {
        super(message);
        this.name = 'InvalidRuleError';
        this.code = 'INVALID_RULE';
    }
}

// Every channel must belong to the user. Returns the unique ids.
async function checkChannels(client, userId, channelIds) {
    const ids = [...new Set((channelIds || []).map(Number))];

    if (ids.length === 0) return ids;

    const found = await client.query(
        `SELECT id FROM notification_channels
         WHERE user_id = $1 AND id = ANY($2::int[])`,
        [userId, ids]
    );

    if (found.rows.length !== ids.length) {
        throw new InvalidRuleError(
            'One or more notification channels were not found'
        );
    }

    return ids;
}

async function replaceChannels(client, ruleId, channelIds) {
    await client.query(
        'DELETE FROM alert_rule_notification_channels WHERE rule_id = $1',
        [ruleId]
    );

    if (channelIds.length > 0) {
        await client.query(
            `INSERT INTO alert_rule_notification_channels (rule_id, channel_id)
             SELECT $1, channel_id FROM unnest($2::int[]) AS channel_id`,
            [ruleId, channelIds]
        );
    }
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

        // Counted under the same lock as the duplicate check.
        await assertRuleLimit(client, userId);

        const routing = rule.notification_routing ?? 'ALL';
        const channelIds = routing === 'SELECTED'
            ? await checkChannels(client, userId, rule.channel_ids)
            : [];

        const result = await client.query(`
            INSERT INTO alert_rules (
                user_id,
                host_id,
                metric_name,
                operator,
                threshold,
                duration,
                is_active,
                severity,
                critical_threshold,
                recovery_threshold,
                duration_seconds,
                notification_routing,
                renotify_minutes,
                no_data_minutes
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
            RETURNING id
        `, [
            userId,
            rule.host_id,
            rule.metric_name,
            rule.operator,
            rule.threshold,
            rule.duration,
            rule.is_active,
            rule.severity,
            rule.critical_threshold ?? null,
            rule.recovery_threshold ?? null,
            rule.duration_seconds ?? null,
            routing,
            rule.renotify_minutes ?? null,
            rule.no_data_minutes ?? null
        ]);

        const id = result.rows[0].id;

        await replaceChannels(client, id, channelIds);

        const created = await fetchRule(client, id, userId);

        await client.query('COMMIT');
        return created;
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
        'severity',
        'critical_threshold',
        'recovery_threshold',
        'duration_seconds',
        'notification_routing',
        'renotify_minutes',
        'no_data_minutes'
    ];

    const fields = allowedFields.filter(
        field => Object.prototype.hasOwnProperty.call(updates, field)
    );
    const hasChannels = Object.prototype.hasOwnProperty.call(updates, 'channel_ids');

    if (fields.length === 0 && !hasChannels) {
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

        let channelIds = null;

        if (merged.notification_routing === 'ALL') {
            channelIds = [];
        } else if (hasChannels) {
            channelIds = await checkChannels(client, userId, updates.channel_ids);
        }

        if (fields.length > 0) {
            const values = fields.map(field => updates[field]);
            const assignments = fields.map(
                (field, index) => `${field} = $${index + 1}`
            );

            values.push(id, userId);

            await client.query(`
                UPDATE alert_rules
                SET ${assignments.join(', ')}
                WHERE id = $${values.length - 1}
                  AND user_id = $${values.length}
            `, values);
        }

        if (channelIds !== null) {
            await replaceChannels(client, id, channelIds);
        }

        const updated = await fetchRule(client, id, userId);

        await client.query('COMMIT');
        return updated;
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
    InvalidRuleError,
    sampleTimeMs,
    isStaleSample,
    getAlertSeverity,
    evaluateAlerts,
    fetchAlerts,
    fetchAlertHistory,
    fetchAlertFilterOptions,
    acknowledgeAlert,
    fetchRules,
    createRule,
    updateRule,
    deleteRule
};