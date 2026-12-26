const pool = require('../config/db');
const { OFFLINE_THRESHOLD_SECONDS, statusSql } = require('../utils/hostStatus');
const {
    isUserMuted,
    queueMetricChange
} = require('./metricAlertNotification.service');
const {
    processAlertNotificationOutbox
} = require('./alertNotificationOutbox.service');

// "No data" condition: a rule with no_data_minutes also alerts when its metric
// stops arriving while the host is still online (for example an optional
// metric whose collector broke, or a host that reports only a heartbeat).
//
// A host that is offline is the host-offline alert's business, so it never
// opens a no-data alert, and a metric the host never reported does not either.
// The alert closes when the metric is seen again.
//
// A job rather than part of ingestion: nothing arrives to trigger a check.

const noDataSeverity = (rule) =>
    rule.critical_threshold == null && rule.severity === 'critical'
        ? 'Critical'
        : 'Warning';

async function ensureState(client, hostId, ruleId) {
    await client.query(`
        INSERT INTO alert_rule_states (
            host_id, rule_id, consecutive_breaches, is_breaching, updated_at
        )
        VALUES ($1, $2, 0, false, NOW())
        ON CONFLICT (host_id, rule_id) DO NOTHING
    `, [hostId, ruleId]);
}

async function openNoDataAlert(client, candidate) {
    await ensureState(client, candidate.host_id, candidate.rule_id);

    const locked = await client.query(`
        SELECT no_data_alert_id
        FROM alert_rule_states
        WHERE host_id = $1 AND rule_id = $2
        FOR UPDATE
    `, [candidate.host_id, candidate.rule_id]);

    if (locked.rows[0].no_data_alert_id !== null) return false;

    const severity = noDataSeverity(candidate);
    const ageMinutes = Math.round(Number(candidate.age_seconds) / 6) / 10;

    const opened = await client.query(`
        INSERT INTO alerts (
            metric_name, metric_value, average_value, severity,
            host_id, rule_id, kind, timestamp
        )
        VALUES ($1, $2, $3, $4, $5, $6, 'no_data', NOW())
        RETURNING id
    `, [
        candidate.metric_name,
        ageMinutes,
        candidate.no_data_minutes,
        severity,
        candidate.host_id,
        candidate.rule_id
    ]);

    const muted = await isUserMuted(candidate.user_id, client, candidate.host_id);
    const notification = await queueMetricChange(client, {
        kind: 'no_data',
        alertId: opened.rows[0].id,
        userId: candidate.user_id,
        ruleId: candidate.rule_id,
        hostId: candidate.host_id,
        hostName: candidate.host_name,
        metricName: candidate.metric_name,
        value: ageMinutes,
        threshold: candidate.threshold,
        operator: candidate.operator,
        severity,
        noDataMinutes: candidate.no_data_minutes,
        channelIds: candidate.routed_channel_ids
    }, {
        hostName: candidate.host_name,
        muted,
        triggerWasNotified: true
    });

    await client.query(`
        UPDATE alert_rule_states
        SET no_data_alert_id = $3,
            no_data_notified = $4,
            updated_at = NOW()
        WHERE host_id = $1 AND rule_id = $2
    `, [
        candidate.host_id,
        candidate.rule_id,
        opened.rows[0].id,
        notification.triggerNotified
    ]);

    return true;
}

async function closeNoDataAlert(client, candidate, { announce }) {
    const locked = await client.query(`
        SELECT no_data_alert_id, no_data_notified
        FROM alert_rule_states
        WHERE host_id = $1 AND rule_id = $2
        FOR UPDATE
    `, [candidate.host_id, candidate.rule_id]);

    const state = locked.rows[0];

    if (!state || state.no_data_alert_id === null) return false;

    await client.query(`
        UPDATE alerts
        SET resolved_at = NOW()
        WHERE id = $1 AND resolved_at IS NULL
    `, [state.no_data_alert_id]);

    if (announce) {
        const muted = await isUserMuted(candidate.user_id, client, candidate.host_id);

        await queueMetricChange(client, {
            kind: 'data_resumed',
            alertId: state.no_data_alert_id,
            userId: candidate.user_id,
            ruleId: candidate.rule_id,
            hostId: candidate.host_id,
            hostName: candidate.host_name,
            metricName: candidate.metric_name,
            value: 0,
            threshold: candidate.threshold,
            operator: candidate.operator,
            severity: null,
            noDataMinutes: candidate.no_data_minutes,
            channelIds: candidate.routed_channel_ids
        }, {
            hostName: candidate.host_name,
            muted,
            triggerWasNotified: state.no_data_notified !== false
        });
    }

    await client.query(`
        UPDATE alert_rule_states
        SET no_data_alert_id = NULL,
            no_data_notified = TRUE,
            updated_at = NOW()
        WHERE host_id = $1 AND rule_id = $2
    `, [candidate.host_id, candidate.rule_id]);

    return true;
}

// Sends the first notice for a "no data" alert that opened during a
// maintenance window and is still open now that the window is over.
async function announceNoDataAlert(client, candidate) {
    const locked = await client.query(`
        SELECT s.no_data_alert_id
        FROM alert_rule_states s
        JOIN alerts a ON a.id = s.no_data_alert_id
        WHERE s.host_id = $1
          AND s.rule_id = $2
          AND s.no_data_notified = FALSE
          AND a.resolved_at IS NULL
          AND a.acknowledged_at IS NULL
        FOR UPDATE OF s
    `, [candidate.host_id, candidate.rule_id]);

    if (locked.rows.length === 0) return false;

    // A rule whose selected channels were all deleted has nobody to tell.
    if (candidate.routed_channel_ids?.length === 0) return false;

    if (await isUserMuted(candidate.user_id, client, candidate.host_id)) {
        return false;
    }

    const notification = await queueMetricChange(client, {
        kind: 'no_data',
        alertId: locked.rows[0].no_data_alert_id,
        userId: candidate.user_id,
        ruleId: candidate.rule_id,
        hostId: candidate.host_id,
        hostName: candidate.host_name,
        metricName: candidate.metric_name,
        value: Math.round(Number(candidate.age_seconds) / 6) / 10,
        threshold: candidate.threshold,
        operator: candidate.operator,
        severity: noDataSeverity(candidate),
        noDataMinutes: candidate.no_data_minutes,
        channelIds: candidate.routed_channel_ids
    }, {
        hostName: candidate.host_name,
        muted: false,
        triggerWasNotified: true
    });

    await client.query(`
        UPDATE alert_rule_states
        SET no_data_notified = $3,
            updated_at = NOW()
        WHERE host_id = $1 AND rule_id = $2
    `, [candidate.host_id, candidate.rule_id, notification.triggerNotified]);

    return notification.queued;
}

async function inTransaction(work) {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        try {
            await client.query('ROLLBACK');
        } catch (rollbackError) {
            console.error('No-data check rollback error:', rollbackError);
        }

        throw error;
    } finally {
        client.release();
    }
}

// One pass over every active rule that has a no-data limit. Returns counts.
async function checkNoData() {
    const summary = { opened: 0, announced: 0, resumed: 0, cleared: 0 };

    // Rules whose no-data limit was removed while an alert was open: close it
    // quietly, the same as deleting or disabling a rule does.
    const orphans = await pool.query(`
        SELECT s.host_id, s.rule_id
        FROM alert_rule_states s
        JOIN alert_rules r ON r.id = s.rule_id
        WHERE s.no_data_alert_id IS NOT NULL
          AND r.no_data_minutes IS NULL
    `);

    for (const orphan of orphans.rows) {
        const cleared = await inTransaction(client =>
            closeNoDataAlert(client, orphan, { announce: false })
        );

        if (cleared) summary.cleared += 1;
    }

    const candidates = await pool.query(`
        SELECT
            ar.id AS rule_id,
            ar.user_id,
            ar.metric_name,
            ar.operator,
            ar.threshold,
            ar.severity,
            ar.critical_threshold,
            ar.no_data_minutes,
            h.id AS host_id,
            h.name AS host_name,
            (${statusSql('h', 1)}) = 'online' AS host_online,
            s.no_data_alert_id,
            s.no_data_notified,
            EXTRACT(EPOCH FROM (NOW() - latest.last_at)) AS age_seconds,
            CASE
                WHEN ar.notification_routing = 'SELECTED' THEN COALESCE((
                    SELECT array_agg(c.channel_id ORDER BY c.channel_id)
                    FROM alert_rule_notification_channels c
                    WHERE c.rule_id = ar.id
                ), ARRAY[]::int[])
                ELSE NULL
            END AS routed_channel_ids
        FROM alert_rules ar
        JOIN hosts h
          ON h.user_id = ar.user_id
         AND (ar.host_id IS NULL OR ar.host_id = h.id)
        LEFT JOIN alert_rule_states s
          ON s.rule_id = ar.id AND s.host_id = h.id
        CROSS JOIN LATERAL (
            SELECT MAX(o.collected_at) AS last_at
            FROM metric_observations o
            WHERE o.host_id = h.id
              AND o.metric_name = ar.metric_name
              AND o.tags = '{}'::jsonb
        ) latest
        WHERE ar.is_active = true
          AND ar.no_data_minutes IS NOT NULL
          AND latest.last_at IS NOT NULL
    `, [OFFLINE_THRESHOLD_SECONDS]);

    for (const candidate of candidates.rows) {
        const limitSeconds = Number(candidate.no_data_minutes) * 60;
        const stale = Number(candidate.age_seconds) > limitSeconds;
        const open = candidate.no_data_alert_id !== null;

        if (open && !candidate.host_online) {
            const cleared = await inTransaction(client =>
                closeNoDataAlert(client, candidate, { announce: false })
            );

            if (cleared) summary.cleared += 1;
        } else if (stale && candidate.host_online && !open) {
            const opened = await inTransaction(client =>
                openNoDataAlert(client, candidate)
            );

            if (opened) summary.opened += 1;
        } else if (stale && open && candidate.no_data_notified === false) {
            const announced = await inTransaction(client =>
                announceNoDataAlert(client, candidate)
            );

            if (announced) summary.announced += 1;
        } else if (!stale && open) {
            const closed = await inTransaction(client =>
                closeNoDataAlert(client, candidate, { announce: true })
            );

            if (closed) summary.resumed += 1;
        }
    }

    if (summary.opened || summary.announced || summary.resumed) {
        void processAlertNotificationOutbox();
    }

    return summary;
}

module.exports = { checkNoData };
