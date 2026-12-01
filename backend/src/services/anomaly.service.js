const pool = require('../config/db');
const { METRIC_NAMES } = require('../config/metrics');
const { loadAnomalyConfig } = require('../config/anomalyConfig');
const { serializeAnomaly } = require('../config/anomalyMetrics');

const config = loadAnomalyConfig();

const verifyHostOwnership = async (hostId, userId) => {

    const result = await pool.query(
        'SELECT id FROM hosts WHERE id = $1 AND user_id = $2',
        [hostId, userId]
    );

    return result.rows.length > 0;
};

const fetchAnomalies = async (hostId, limit = 50) => {

    const result = await pool.query(
        `SELECT id, metric_name, value, baseline_mean, baseline_stddev, deviation_score,
                severity, source, bucket_start, ended_at, timestamp, service_name, route,
                status, status_updated_at, status_updated_by, notified_at
         FROM anomalies
         WHERE host_id = $1
         ORDER BY timestamp DESC
         LIMIT $2`,
        [hostId, limit]
    );

    // serializeAnomaly adds metric_label, unit and direction. The raw columns
    // are kept so existing consumers (status_updated_by, notified_at) still work.
    return result.rows.map((row) => ({ ...row, ...serializeAnomaly(row) }));
};

// Detection state per metric for one host:
//   collecting  no baseline yet (fewer than the minimum hourly samples)
//   warming_up  a baseline exists but rests on fewer than `warmupSamples`
//               hours, so nothing is reported yet
//   active      anomalies are reported; `seasonality` says which baseline is
//               used: overall, hour_of_day or hour_of_week
const fetchDetectionState = async (hostId) => {
    const result = await pool.query(
        `SELECT metric_name, season_type,
                COUNT(*)::int AS slots,
                MAX(sample_count)::int AS max_samples,
                MAX(updated_at) AS updated_at
         FROM metric_baselines
         WHERE host_id = $1
         GROUP BY metric_name, season_type`,
        [hostId]
    );

    const byMetric = new Map();

    for (const row of result.rows) {
        if (!byMetric.has(row.metric_name)) {
            byMetric.set(row.metric_name, {});
        }
        byMetric.get(row.metric_name)[row.season_type] = row;
    }

    return {
        warmup_samples: config.warmupSamples,
        fast_path: {
            enabled: config.fast.enabled,
            consecutive_buckets: config.fast.consecutiveBuckets
        },
        metrics: METRIC_NAMES.map((metricName) => {
            const seasons = byMetric.get(metricName) || {};
            const overall = seasons.overall;

            const overallReady = Boolean(
                overall && overall.max_samples >= config.warmupSamples
            );
            const weeklyReady = Boolean(
                seasons.hour_of_week &&
                seasons.hour_of_week.max_samples >= config.seasonality.hour_of_week.minSamples
            );
            const dailyReady = Boolean(
                seasons.hour_of_day &&
                seasons.hour_of_day.max_samples >= config.seasonality.hour_of_day.minSamples
            );

            let state = 'collecting';
            let seasonality = null;

            if (overall) {
                state = overallReady ? 'active' : 'warming_up';

                if (overallReady) {
                    seasonality = weeklyReady
                        ? 'hour_of_week'
                        : dailyReady
                            ? 'hour_of_day'
                            : 'overall';
                }
            }

            return {
                metric_name: metricName,
                state,
                seasonality,
                samples: overall ? overall.max_samples : 0,
                baseline_updated_at: overall ? overall.updated_at : null
            };
        })
    };
};


async function updateAnomalyStatus(anomalyId, userId, status) {
    const result = await pool.query(
        `UPDATE anomalies a
         SET status = $3,
             status_updated_at = NOW(),
             status_updated_by = $2
         FROM hosts h
         WHERE a.id = $1
           AND a.host_id = h.id
           AND h.user_id = $2
         RETURNING a.id, a.status, a.status_updated_at, a.status_updated_by`,
        [anomalyId, userId, status]
    );

    return result.rows[0] || null;
}

async function muteAnomalySeries(userId, hostId, metricName, serviceName, route, durationMinutes) {
    const result = await pool.query(
        `INSERT INTO anomaly_mutes (
             user_id, host_id, metric_name, service_name, route, muted_until
         )
         SELECT $1, h.id, $3, $4, $5,
                NOW() + ($6 * INTERVAL '1 minute')
         FROM hosts h
         WHERE h.id = $2 AND h.user_id = $1
         ON CONFLICT (host_id, metric_name, service_name, route)
         DO UPDATE SET
             user_id = EXCLUDED.user_id,
             muted_until = EXCLUDED.muted_until
         RETURNING host_id, metric_name, service_name, route, muted_until`,
        [userId, hostId, metricName, serviceName || '', route || '', durationMinutes]
    );

    return result.rows[0] || null;
}
module.exports = {
    verifyHostOwnership,
    fetchAnomalies,
    fetchDetectionState,
    updateAnomalyStatus,
    muteAnomalySeries
};
