const db = require('../config/db');

// 0 turns that cleanup off. Anything that is not a whole number >= 0 falls
// back to the default.
const daysFromEnv = (name, fallback) => {
    const raw = process.env[name];

    if (raw === undefined || raw === '') return fallback;

    const value = Number(raw);

    return Number.isInteger(value) && value >= 0 ? value : fallback;
};

const ALERT_RETENTION_DAYS = daysFromEnv('ALERT_RETENTION_DAYS', 90);
const OUTBOX_RETENTION_DAYS = daysFromEnv('ALERT_OUTBOX_RETENTION_DAYS', 14);
const BATCH_SIZE = 5000;

// Alerts that are still open are never removed, whatever their age:
//  - APM, process and host-offline alerts are open while resolved_at is empty;
//  - a host metric alert is open while its rule is still breaching on that host,
//    and a "no data" alert while its rule still has it open.
const OPEN_ALERT = `
    (
        (
            a.resolved_at IS NULL
            AND (
                a.process_pid IS NOT NULL
                OR LEFT(a.metric_name, 4) = 'apm_'
                OR a.metric_name = 'host_offline'
            )
        )
        OR EXISTS (
            SELECT 1
            FROM alert_rule_states s
            JOIN alert_rules r ON r.id = s.rule_id
            WHERE (
                    (s.open_alert_id = a.id AND s.is_breaching = true)
                    OR s.no_data_alert_id = a.id
                  )
              AND r.is_active = true
        )
    )
`;

async function deleteInBatches(sql, params, batchSize) {
    let total = 0;

    for (;;) {
        const result = await db.query(sql, [...params, batchSize]);

        total += result.rowCount;

        if (result.rowCount < batchSize) return total;
    }
}

// Daily cleanup of the alerts table and the notification outbox.
async function cleanupAlerts({
    alertRetentionDays = ALERT_RETENTION_DAYS,
    outboxRetentionDays = OUTBOX_RETENTION_DAYS,
    batchSize = BATCH_SIZE
} = {}) {
    let alertsDeleted = 0;
    let outboxDeleted = 0;

    if (alertRetentionDays > 0) {
        alertsDeleted = await deleteInBatches(
            `DELETE FROM alerts
             WHERE id IN (
                 SELECT a.id
                 FROM alerts a
                 -- Age counts from when the alert was resolved. Alerts without
                 -- a resolved_at fall back to when they were triggered.
                 WHERE COALESCE(a.resolved_at, a.timestamp)
                           < NOW() - make_interval(days => $1)
                   AND NOT ${OPEN_ALERT}
                 ORDER BY a.id
                 LIMIT $2
             )`,
            [alertRetentionDays],
            batchSize
        );
    }

    // Only finished messages: a message that is still being retried stays.
    if (outboxRetentionDays > 0) {
        outboxDeleted = await deleteInBatches(
            `DELETE FROM alert_notification_outbox
             WHERE id IN (
                 SELECT id
                 FROM alert_notification_outbox
                 WHERE status <> 'pending'
                   AND finished_at < NOW() - make_interval(days => $1)
                 ORDER BY id
                 LIMIT $2
             )`,
            [outboxRetentionDays],
            batchSize
        );
    }

    return { alertsDeleted, outboxDeleted };
}

module.exports = {
    ALERT_RETENTION_DAYS,
    OUTBOX_RETENTION_DAYS,
    cleanupAlerts
};
