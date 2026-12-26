const db = require('../config/db');
const { notifyUser } = require('./notification.service');
const { isUserMuted } = require('./metricAlertNotification.service');
const { buildAnomalyEvent } = require('./anomalyEvents');
const { SEVERITY_RANK } = require('../config/anomalyMetrics');

const MAX_NOTIFY_AGE_MS = 24 * 60 * 60 * 1000;
const BATCH_SIZE = 200;
const CLAIM_LEASE_MINUTES = 5;

function minimumSeverity(env = process.env) {
    const configured = String(env.ANOMALY_NOTIFY_MIN_SEVERITY || '').toLowerCase();

    return Object.hasOwn(SEVERITY_RANK, configured) ? configured : 'warning';
}

const seriesKey = (hostId, metricName, serviceName, route) =>
    `${hostId}|${metricName}|${serviceName || ''}|${route || ''}`;

// ended_at means different things for the two kinds of anomaly. A host metric
// row (route IS NULL) always has it: it is the end of the last anomalous bucket.
// An APM route row has it only once the incident has recovered. So only a
// recovered APM incident is dropped because it ended.
async function claimPendingAnomalies(limit = BATCH_SIZE) {
    const result = await db.query(
        `WITH suppressed AS (
             UPDATE anomalies a
             SET notified_at = NOW(), notification_claimed_at = NULL
             WHERE a.notified_at IS NULL
               AND a.host_id IS NOT NULL
               AND (
                   (a.route IS NOT NULL AND a.ended_at IS NOT NULL)
                   OR (
                       COALESCE(a.status, 'open') = 'open'
                       AND EXISTS (
                           SELECT 1
                           FROM anomaly_mutes m
                           WHERE m.host_id = a.host_id
                             AND m.metric_name = a.metric_name
                             AND COALESCE(m.service_name, '') = COALESCE(a.service_name, '')
                             AND COALESCE(m.route, '') = COALESCE(a.route, '')
                             AND m.muted_until > NOW()
                       )
                   )
               )
             RETURNING a.id
         ),
         candidates AS (
             SELECT a.id
             FROM anomalies a
             WHERE a.notified_at IS NULL
               AND a.host_id IS NOT NULL
               AND (a.route IS NULL OR a.ended_at IS NULL)
               AND NOT EXISTS (
                   SELECT 1 FROM suppressed s WHERE s.id = a.id
               )
               AND COALESCE(a.status, 'open') = 'open'
               AND (
                   a.notification_claimed_at IS NULL
                   OR a.notification_claimed_at < NOW() - ($2 * INTERVAL '1 minute')
               )
               AND NOT EXISTS (
                   SELECT 1
                   FROM anomaly_mutes m
                   WHERE m.host_id = a.host_id
                     AND m.metric_name = a.metric_name
                     AND COALESCE(m.service_name, '') = COALESCE(a.service_name, '')
                     AND COALESCE(m.route, '') = COALESCE(a.route, '')
                     AND m.muted_until > NOW()
               )
             ORDER BY a.id
             LIMIT $1
             FOR UPDATE OF a SKIP LOCKED
         )
         UPDATE anomalies a
         SET notification_claimed_at = NOW()
         FROM candidates c, hosts h
         WHERE a.id = c.id
           AND h.id = a.host_id
         RETURNING a.id, a.host_id, a.metric_name, a.value,
                   a.baseline_mean, a.baseline_stddev, a.deviation_score,
                   a.severity, a.status, a.bucket_start, a.timestamp,
                   a.service_name, a.route, h.user_id, h.name AS host_name`,
        [limit, CLAIM_LEASE_MINUTES]
    );

    return result.rows;
}

async function markHandled(id) {
    await db.query(
        `UPDATE anomalies
         SET notified_at = NOW(), notification_claimed_at = NULL
         WHERE id = $1 AND notified_at IS NULL`,
        [id]
    );
}

async function releaseClaim(id) {
    await db.query(
        `UPDATE anomalies
         SET notification_claimed_at = NULL
         WHERE id = $1 AND notified_at IS NULL`,
        [id]
    );
}

async function loadActiveMutes(hostIds) {
    if (hostIds.length === 0) return new Set();

    const result = await db.query(
        `SELECT host_id, metric_name, service_name, route
         FROM anomaly_mutes
         WHERE host_id = ANY($1::int[])
           AND muted_until > NOW()`,
        [hostIds]
    );

    return new Set(
        result.rows.map((row) =>
            seriesKey(row.host_id, row.metric_name, row.service_name, row.route)
        )
    );
}

async function dispatchAnomalyNotifications(now = Date.now()) {
    const summary = {
        claimed: 0,
        sent: 0,
        skippedSeverity: 0,
        skippedStale: 0,
        skippedMuted: 0,
        skippedMaintenance: 0,
        failed: 0
    };

    try {
        const rows = await claimPendingAnomalies();
        summary.claimed = rows.length;

        if (rows.length === 0) return summary;

        const minimumRank = SEVERITY_RANK[minimumSeverity()];
        const mutes = await loadActiveMutes([...new Set(rows.map((row) => row.host_id))]);
        const maintenanceByHost = new Map();

        for (const row of rows) {
            try {
                const detectedAt = new Date(row.bucket_start || row.timestamp).getTime();

                if (!Number.isFinite(detectedAt) || now - detectedAt > MAX_NOTIFY_AGE_MS) {
                    summary.skippedStale += 1;
                    await markHandled(row.id);
                    continue;
                }

                const severity = SEVERITY_RANK[row.severity];

                if (!severity || severity < minimumRank) {
                    summary.skippedSeverity += 1;
                    await markHandled(row.id);
                    continue;
                }

                if (row.status && row.status !== 'open') {
                    await markHandled(row.id);
                    continue;
                }

                if (mutes.has(seriesKey(row.host_id, row.metric_name, row.service_name, row.route))) {
                    summary.skippedMuted += 1;
                    await markHandled(row.id);
                    continue;
                }

                // A host's owner never changes, so the host is enough as key.
                if (!maintenanceByHost.has(row.host_id)) {
                    maintenanceByHost.set(
                        row.host_id,
                        await isUserMuted(row.user_id, undefined, row.host_id)
                    );
                }

                if (maintenanceByHost.get(row.host_id)) {
                    summary.skippedMaintenance += 1;
                    await markHandled(row.id);
                    continue;
                }

                const results = await notifyUser(row.user_id, buildAnomalyEvent(row));
                const delivered = Array.isArray(results) && results.some((result) => result.ok);

                if (delivered) {
                    summary.sent += 1;
                    if (results.some((result) => !result.ok)) {
                        console.error(`Some notification channels failed for anomaly ${row.id}`);
                    }
                    await markHandled(row.id);
                } else {
                    summary.failed += 1;
                    await releaseClaim(row.id);
                }
            } catch (error) {
                summary.failed += 1;
                console.error(`Anomaly notification failed for ${row.id}:`, error.message);

                try {
                    await releaseClaim(row.id);
                } catch (releaseError) {
                    console.error(`Could not release anomaly claim ${row.id}:`, releaseError.message);
                }
            }
        }
    } catch (error) {
        console.error('Anomaly notification dispatch failed:', error);
    }

    return summary;
}

module.exports = {
    dispatchAnomalyNotifications,
    claimPendingAnomalies,
    minimumSeverity,
    MAX_NOTIFY_AGE_MS
};