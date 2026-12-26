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
                       a.timestamp AS opened_at,
                       a.resolved_at AS open_resolved_at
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

                const muted = await isUserMuted(rule.user_id, client, metric.host_id);
                const notification = await queueMetricChange(client, {
                    ...change,
                    alertId: opened.rows[0].id,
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

                const muted = await isUserMuted(rule.user_id, client, metric.host_id);
                const notification = await queueMetricChange(client, {
                    ...change,
                    alertId: row.open_alert_id,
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

                const muted = await isUserMuted(rule.user_id, client, metric.host_id);
                await queueMetricChange(client, {
                    ...change,
                    alertId: row.open_alert_id,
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

                await sendNoticeIfDue(client, {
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

// Sends what is due for an alert that is still breaching:
//
// - The first notice, if it was held back by a maintenance window. It goes out
//   with the first breaching sample after the window, whether or not reminders
//   are on, and lets the recovery be announced too.
// - A reminder every `renotify_minutes`, if the rule has them. A reminder that
//   falls inside a window is skipped (not saved as suppressed) and sent as soon
//   as the window ends.
//
// Nothing is sent once the alert is resolved or acknowledged.
async function sendNoticeIfDue(client, { rule, row, change, severity, enabled }) {
    if (!enabled || !row.open_alert_id) return;

    if (row.open_acknowledged_at || row.open_resolved_at) return;

    // A rule whose selected channels were all deleted has nobody to tell.
    if (Array.isArray(change.channelIds) && change.channelIds.length === 0) return;

    const firstAnnouncement = row.trigger_notified === false;
    const now = Date.now();

    if (!firstAnnouncement) {
        if (!rule.renotify_minutes) return;

        const lastNotified = toMs(row.last_notified_at) ?? toMs(row.opened_at);

        if (lastNotified === null) return;

        if (now - lastNotified < Number(rule.renotify_minutes) * 60 * 1000) return;
    }

    if (await isUserMuted(rule.user_id, client, change.hostId)) return;

    const level = severity === 'critical' ? 'critical' : 'warning';
    const crossed = thresholdFor(rule, level);
    const openedMs = toMs(row.opened_at);

    const notification = await queueMetricChange(client, {
        ...change,
        alertId: row.open_alert_id,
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
    evaluateAlerts,
    fetchRules,
    createRule,
    updateRule,
    deleteRule
};