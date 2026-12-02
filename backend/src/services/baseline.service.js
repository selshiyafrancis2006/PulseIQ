const pool = require('../config/db');
const { METRIC_NAMES } = require('../config/metrics');
const {
    loadAnomalyConfig,
    getRule,
    evaluateDeviation
} = require('../config/anomalyConfig');
const {
    hostToleranceJoin,
    toleranceFromRow,
    reopenAssignments
} = require('./anomalyFeedback');

const config = loadAnomalyConfig();

const BASELINE_HOLDOUT_HOURS = 1;
const MAD_TO_STDDEV = 1.4826;
const FALLBACK_STDDEV = 0.01;
const DEFAULT_BASELINE_MAX_AGE_MINUTES = 180;

const HOUR_MS = 60 * 60 * 1000;
const FIVE_MINUTES_MS = 5 * 60 * 1000;
const ANOMALY_DETECTION_LOCK = [7002, 2];

// Reasons that stop a deviation which was large enough in z-score terms.
// 'feedback' is a deviation no larger than one the user already marked as
// expected or not an anomaly (see anomalyFeedback.js).
const GUARD_REASONS = new Set([
    'direction',
    'min_delta',
    'min_ratio',
    'feedback'
]);

const SEASON_KEY_SQL = Object.freeze({
    overall: '0',
    hour_of_day:
        'EXTRACT(HOUR FROM r.bucket_start AT TIME ZONE \'UTC\')::int',
    hour_of_week:
        '(EXTRACT(DOW FROM r.bucket_start AT TIME ZONE \'UTC\')::int * 24 + ' +
        'EXTRACT(HOUR FROM r.bucket_start AT TIME ZONE \'UTC\')::int)'
});

const SEASON_TYPES = Object.freeze([
    'overall',
    'hour_of_day',
    'hour_of_week'
]);

const readInteger = (value, fallback, minimum) => {
    const parsed = Number.parseInt(value, 10);

    return Number.isInteger(parsed) && parsed >= minimum
        ? parsed
        : fallback;
};

const getBaselineMaxAgeMinutes = () =>
    readInteger(
        process.env.ANOMALY_BASELINE_MAX_AGE_MINUTES,
        DEFAULT_BASELINE_MAX_AGE_MINUTES,
        1
    );

const metricValuesSql = (alias) => METRIC_NAMES
    .map(name => `('${name}', ${alias}.${name}_avg)`)
    .join(',\n            ');

const acquireDetectionLock = async (client) => {
    await client.query(
        'SELECT pg_advisory_xact_lock($1, $2)',
        ANOMALY_DETECTION_LOCK
    );
};

const baselineJoin = (warmupParam, freshnessParam) => {
    const hourOfDay = SEASON_KEY_SQL.hour_of_day;
    const hourOfWeek = SEASON_KEY_SQL.hour_of_week;

    return `
        JOIN LATERAL (
            SELECT
                candidate.mean,
                candidate.stddev,
                candidate.season_type
            FROM metric_baselines candidate
            WHERE candidate.host_id = r.host_id
              AND candidate.metric_name = metric_values.metric_name
              AND candidate.updated_at >=
                    NOW() - (${freshnessParam}::int * INTERVAL '1 minute')
              AND (
                    (
                        candidate.season_type = 'overall'
                        AND candidate.season_key = 0
                    )
                    OR (
                        candidate.season_type = 'hour_of_day'
                        AND candidate.season_key = ${hourOfDay}
                    )
                    OR (
                        candidate.season_type = 'hour_of_week'
                        AND candidate.season_key = ${hourOfWeek}
                    )
              )
              AND EXISTS (
                    SELECT 1
                    FROM metric_baselines overall_baseline
                    WHERE overall_baseline.host_id = candidate.host_id
                      AND overall_baseline.metric_name = candidate.metric_name
                      AND overall_baseline.season_type = 'overall'
                      AND overall_baseline.season_key = 0
                      AND overall_baseline.sample_count >= ${warmupParam}::int
                      AND overall_baseline.updated_at >=
                            NOW() - (${freshnessParam}::int * INTERVAL '1 minute')
              )
            ORDER BY CASE candidate.season_type
                WHEN 'hour_of_week' THEN 1
                WHEN 'hour_of_day' THEN 2
                ELSE 3
            END
            LIMIT 1
        ) b ON TRUE
    `;
};

const upsertBaseline = async (
    hostId,
    metricName,
    seasonType,
    seasonKey,
    row
) => {
    const mad = Number(row.mad);
    const trimmedStddev = Number(row.trimmed_stddev);

    const robustStddev = Number.isFinite(mad) && mad > 0
        ? mad * MAD_TO_STDDEV
        : trimmedStddev;

    const stddev = Math.max(
        Number.isFinite(robustStddev) ? robustStddev : FALLBACK_STDDEV,
        FALLBACK_STDDEV
    );

    await pool.query(`
        INSERT INTO metric_baselines (
            host_id,
            metric_name,
            season_type,
            season_key,
            mean,
            stddev,
            sample_count,
            updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
        ON CONFLICT (host_id, metric_name, season_type, season_key)
        DO UPDATE SET
            mean = EXCLUDED.mean,
            stddev = EXCLUDED.stddev,
            sample_count = EXCLUDED.sample_count,
            updated_at = NOW()
    `, [
        hostId,
        metricName,
        seasonType,
        seasonKey,
        Number(row.median),
        stddev,
        Number(row.sample_count)
    ]);
};

const recomputeSeasonalBaseline = async (
    hostId,
    metricName,
    seasonType
) => {
    const settings = config.seasonality[seasonType];
    const seasonExpression = SEASON_KEY_SQL[seasonType];
    const metricColumn = `${metricName}_avg`;

    const result = await pool.query(`
        WITH samples AS (
            SELECT
                r.${metricColumn} AS sample_value,
                ${seasonExpression} AS season_key
            FROM metric_rollups_1h r
            WHERE r.host_id = $1
              AND r.bucket_start >=
                    NOW() - ($3::int * INTERVAL '1 day')
              AND r.bucket_start <
                    date_trunc('hour', NOW()) -
                    ($4::int * INTERVAL '1 hour')
              AND r.${metricColumn} IS NOT NULL
              -- Leave out every hour an incident overlaps, not only the hour
              -- the incident started in. An incident covers
              -- [bucket_start, ended_at) and a fast-path incident starts on a
              -- 5-minute boundary, so equality on the hour would miss both
              -- the later hours of a sustained incident and fast-path ones.
              -- An open-ended row (no ended_at) covers its own hour.
              -- An incident the user marked 'not_anomaly' is not left out:
              -- those hours are normal, so the baseline learns them.
              AND NOT EXISTS (
                    SELECT 1
                    FROM anomalies a
                    WHERE a.host_id = r.host_id
                      AND a.metric_name = $2
                      AND a.route IS NULL
                      AND a.status <> 'not_anomaly'
                      AND a.bucket_start IS NOT NULL
                      AND a.bucket_start < r.bucket_start + INTERVAL '1 hour'
                      AND COALESCE(
                            a.ended_at,
                            a.bucket_start + INTERVAL '1 hour'
                          ) > r.bucket_start
              )
        ),
        centers AS (
            SELECT
                season_key,
                percentile_cont(0.5)
                    WITHIN GROUP (ORDER BY sample_value) AS median,
                percentile_cont(0.05)
                    WITHIN GROUP (ORDER BY sample_value) AS p05,
                percentile_cont(0.95)
                    WITHIN GROUP (ORDER BY sample_value) AS p95,
                COUNT(*)::int AS sample_count
            FROM samples
            GROUP BY season_key
            HAVING COUNT(*) >= $5::int
        )
        SELECT
            centers.season_key,
            centers.median,
            centers.sample_count,
            (
                SELECT percentile_cont(0.5)
                    WITHIN GROUP (
                        ORDER BY ABS(samples.sample_value - centers.median)
                    )
                FROM samples
                WHERE samples.season_key = centers.season_key
            ) AS mad,
            (
                SELECT STDDEV(samples.sample_value)
                FROM samples
                WHERE samples.season_key = centers.season_key
                  AND samples.sample_value BETWEEN centers.p05 AND centers.p95
            ) AS trimmed_stddev
        FROM centers
        ORDER BY centers.season_key
    `, [
        hostId,
        metricName,
        settings.lookbackDays,
        BASELINE_HOLDOUT_HOURS,
        settings.minSamples
    ]);

    const rows = result.rows || [];

    if (seasonType === 'overall' && rows.length === 0) {
        await pool.query(`
            DELETE FROM metric_baselines
            WHERE host_id = $1
              AND metric_name = $2
        `, [hostId, metricName]);

        return 0;
    }

    for (const row of rows) {
        await upsertBaseline(
            hostId,
            metricName,
            seasonType,
            Number(row.season_key),
            row
        );
    }

    const validKeys = rows.map(row => Number(row.season_key));

    await pool.query(`
        DELETE FROM metric_baselines
        WHERE host_id = $1
          AND metric_name = $2
          AND season_type = $3
          AND NOT (season_key = ANY($4::smallint[]))
    `, [hostId, metricName, seasonType, validKeys]);

    return rows.length;
};

async function recomputeBaselines() {
    const hostsResult = await pool.query(`
        SELECT id
        FROM hosts
        ORDER BY id
    `);

    let baselinesUpdated = 0;

    for (const host of hostsResult.rows || []) {
        for (const metricName of METRIC_NAMES) {
            for (const seasonType of SEASON_TYPES) {
                baselinesUpdated += await recomputeSeasonalBaseline(
                    host.id,
                    metricName,
                    seasonType
                );
            }
        }
    }

    return {
        hostsProcessed: (hostsResult.rows || []).length,
        baselinesUpdated
    };
}

const markBucketProcessed = async (client, candidate) => {
    await client.query(`
        INSERT INTO anomaly_detection_buckets (
            host_id,
            metric_name,
            bucket_start
        )
        VALUES ($1, $2, $3)
        ON CONFLICT (host_id, metric_name, bucket_start)
        DO NOTHING
    `, [
        candidate.host_id,
        candidate.metric_name,
        candidate.bucket_start
    ]);
};

const recordAnomalousBucket = async (client, bucket) => {
    const result = await client.query(`
        WITH target AS (
            SELECT
                existing.id,
                (
                    (existing.source = 'fast' AND $11::text = 'hourly')
                    OR ABS($9::double precision) >
                       ABS(existing.deviation_score)
                ) AS replace_peak
            FROM anomalies existing
            WHERE existing.host_id = $1
              AND existing.metric_name = $2
              AND existing.route IS NULL
              AND existing.bucket_start IS NOT NULL
              AND COALESCE(
                    existing.ended_at,
                    existing.bucket_start + INTERVAL '1 hour'
                  ) >=
                    $3::timestamptz -
                    make_interval(hours => $4::int)
              AND existing.bucket_start < $5::timestamptz
            ORDER BY existing.bucket_start DESC
            LIMIT 1
        ),
        updated AS (
            UPDATE anomalies existing
            SET
                ended_at = GREATEST(
                    COALESCE(
                        existing.ended_at,
                        existing.bucket_start + INTERVAL '1 hour'
                    ),
                    $5::timestamptz
                ),
                severity = CASE
                    WHEN existing.severity = 'critical'
                         OR $10::text = 'critical'
                    THEN 'critical'
                    ELSE 'warning'
                END,
                source = CASE
                    WHEN $11::text = 'hourly' THEN 'hourly'
                    ELSE existing.source
                END,
                value = CASE
                    WHEN target.replace_peak THEN $6
                    ELSE existing.value
                END,
                baseline_mean = CASE
                    WHEN target.replace_peak THEN $7
                    ELSE existing.baseline_mean
                END,
                baseline_stddev = CASE
                    WHEN target.replace_peak THEN $8
                    ELSE existing.baseline_stddev
                END,
                deviation_score = CASE
                    WHEN target.replace_peak THEN $9
                    ELSE existing.deviation_score
                END,
                -- Only a reading beyond the user's feedback gets here, so an
                -- incident marked expected / not_anomaly is reopened and
                -- sent again instead of staying quiet while it gets worse.
                ${reopenAssignments('existing')}
            FROM target
            WHERE existing.id = target.id
            RETURNING existing.id
        ),
        inserted AS (
            INSERT INTO anomalies (
                host_id,
                metric_name,
                value,
                baseline_mean,
                baseline_stddev,
                deviation_score,
                bucket_start,
                ended_at,
                severity,
                source
            )
            SELECT
                $1,
                $2,
                $6,
                $7,
                $8,
                $9,
                $3,
                $5,
                $10,
                $11
            WHERE NOT EXISTS (SELECT 1 FROM updated)
            ON CONFLICT (host_id, metric_name, bucket_start)
                WHERE bucket_start IS NOT NULL
            DO NOTHING
            RETURNING id
        )
        SELECT CASE
            WHEN EXISTS (SELECT 1 FROM updated) THEN 'extended'
            WHEN EXISTS (SELECT 1 FROM inserted) THEN 'detected'
            ELSE NULL
        END AS outcome
    `, [
        bucket.hostId,
        bucket.metricName,
        bucket.bucketStart,
        config.incidentGapHours,
        bucket.bucketEnd,
        bucket.value,
        bucket.mean,
        bucket.stddev,
        bucket.zScore,
        bucket.severity,
        bucket.source
    ]);

    return result.rows?.[0]?.outcome ?? null;
};

async function detectHourlyAnomalies(client) {
    if (!client || typeof client.query !== 'function') {
        throw new TypeError('A database client with query() is required');
    }

    await acquireDetectionLock(client);

    const result = await client.query(`
        SELECT
            r.host_id,
            r.bucket_start,
            metric_values.metric_name,
            metric_values.value,
            b.mean AS baseline_mean,
            b.stddev AS baseline_stddev,
            b.season_type,
            feedback.spike_tolerance AS feedback_spike_tolerance,
            feedback.drop_tolerance AS feedback_drop_tolerance
        FROM metric_rollups_1h r
        CROSS JOIN LATERAL (
            VALUES ${metricValuesSql('r')}
        ) AS metric_values(metric_name, value)
        ${baselineJoin('$1', '$2')}
        ${hostToleranceJoin('$3', 'r.host_id', 'metric_values.metric_name')}
        WHERE r.bucket_start >= NOW() - INTERVAL '7 days'
          AND r.bucket_start < date_trunc('hour', NOW())
          AND metric_values.value IS NOT NULL
          AND NOT EXISTS (
                SELECT 1
                FROM anomaly_detection_buckets processed
                WHERE processed.host_id = r.host_id
                  AND processed.metric_name = metric_values.metric_name
                  AND processed.bucket_start = r.bucket_start
          )
        ORDER BY r.host_id, metric_values.metric_name, r.bucket_start
    `, [
        config.warmupSamples,
        getBaselineMaxAgeMinutes(),
        config.feedback.lookbackDays
    ]);

    const summary = {
        examined: 0,
        detected: 0,
        extended: 0,
        guarded: 0
    };

    for (const candidate of result.rows || []) {
        const evaluation = evaluateDeviation({
            value: Number(candidate.value),
            mean: Number(candidate.baseline_mean),
            stddev: Number(candidate.baseline_stddev)
        }, getRule(config, candidate.metric_name), config, {
            tolerance: toleranceFromRow(
                candidate,
                config.feedback.toleranceFactor
            )
        });

        if (evaluation.anomalous) {
            const bucketStart = new Date(candidate.bucket_start);
            const outcome = await recordAnomalousBucket(client, {
                hostId: candidate.host_id,
                metricName: candidate.metric_name,
                bucketStart,
                bucketEnd: new Date(bucketStart.getTime() + HOUR_MS),
                value: Number(candidate.value),
                mean: Number(candidate.baseline_mean),
                stddev: Number(candidate.baseline_stddev),
                zScore: evaluation.zScore,
                severity: evaluation.severity,
                source: 'hourly'
            });

            if (outcome === 'detected') summary.detected += 1;
            if (outcome === 'extended') summary.extended += 1;
        } else if (GUARD_REASONS.has(evaluation.reason)) {
            summary.guarded += 1;
        }

        await markBucketProcessed(client, candidate);
        summary.examined += 1;
    }

    return summary;
}

async function detectFastAnomalies(client, now = new Date()) {
    if (!client || typeof client.query !== 'function') {
        throw new TypeError('A database client with query() is required');
    }

    const summary = {
        examined: 0,
        detected: 0,
        extended: 0,
        guarded: 0
    };

    if (!config.fast.enabled) {
        return summary;
    }

    await acquireDetectionLock(client);

    const needed = config.fast.consecutiveBuckets;
    const windowEndMs = Math.floor(now.getTime() / FIVE_MINUTES_MS) *
        FIVE_MINUTES_MS;
    const windowStartMs = windowEndMs - needed * FIVE_MINUTES_MS;

    const windowStart = new Date(windowStartMs);
    const windowEnd = new Date(windowEndMs);

    const result = await client.query(`
        SELECT
            r.host_id,
            r.bucket_start,
            metric_values.metric_name,
            metric_values.value,
            b.mean AS baseline_mean,
            b.stddev AS baseline_stddev,
            b.season_type,
            feedback.spike_tolerance AS feedback_spike_tolerance,
            feedback.drop_tolerance AS feedback_drop_tolerance
        FROM metric_rollups_5m r
        CROSS JOIN LATERAL (
            VALUES ${metricValuesSql('r')}
        ) AS metric_values(metric_name, value)
        ${baselineJoin('$4', '$5')}
        ${hostToleranceJoin('$6', 'r.host_id', 'metric_values.metric_name')}
        WHERE r.bucket_start >= $1::timestamptz
          AND r.bucket_start < $2::timestamptz
          AND r.sample_count >= $3::int
          AND metric_values.value IS NOT NULL
        ORDER BY r.host_id, metric_values.metric_name, r.bucket_start
    `, [
        windowStart,
        windowEnd,
        config.fast.minSamples,
        config.warmupSamples,
        getBaselineMaxAgeMinutes(),
        config.feedback.lookbackDays
    ]);

    const groups = new Map();

    for (const row of result.rows || []) {
        const key = `${row.host_id}|${row.metric_name}`;

        if (!groups.has(key)) {
            groups.set(key, []);
        }

        groups.get(key).push(row);
    }

    for (const rows of groups.values()) {
        if (rows.length !== needed) {
            continue;
        }

        const consecutive = rows.every((row, index) =>
            new Date(row.bucket_start).getTime() ===
            windowStartMs + index * FIVE_MINUTES_MS
        );

        if (!consecutive) {
            continue;
        }

        summary.examined += 1;

        const rule = getRule(config, rows[0].metric_name);

        const evaluations = rows.map(row =>
            evaluateDeviation({
                value: Number(row.value),
                mean: Number(row.baseline_mean),
                stddev: Number(row.baseline_stddev)
            }, rule, config, {
                zThreshold: config.fast.zThreshold,
                tolerance: toleranceFromRow(
                    row,
                    config.feedback.toleranceFactor
                )
            })
        );

        const allAnomalous = evaluations.every(item => item.anomalous);
        const direction = evaluations[0].direction;
        const sameDirection = evaluations.every(
            item => item.direction === direction
        );

        if (!allAnomalous || !sameDirection) {
            const reachedZ = evaluations.every(
                item => item.reason !== 'z_score' &&
                        item.reason !== 'invalid'
            );

            if (reachedZ) {
                summary.guarded += 1;
            }

            continue;
        }

        let worstIndex = 0;

        for (let index = 1; index < evaluations.length; index += 1) {
            if (
                Math.abs(evaluations[index].zScore) >
                Math.abs(evaluations[worstIndex].zScore)
            ) {
                worstIndex = index;
            }
        }

        const worstRow = rows[worstIndex];
        const worstEvaluation = evaluations[worstIndex];

        const outcome = await recordAnomalousBucket(client, {
            hostId: worstRow.host_id,
            metricName: worstRow.metric_name,
            bucketStart: new Date(rows[0].bucket_start),
            bucketEnd: windowEnd,
            value: Number(worstRow.value),
            mean: Number(worstRow.baseline_mean),
            stddev: Number(worstRow.baseline_stddev),
            zScore: worstEvaluation.zScore,
            severity: evaluations.some(item => item.severity === 'critical')
                ? 'critical'
                : 'warning',
            source: 'fast'
        });

        if (outcome === 'detected') summary.detected += 1;
        if (outcome === 'extended') summary.extended += 1;
    }

    return summary;
}

async function runHourlyAnomalyDetection() {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const summary = await detectHourlyAnomalies(client);

        await client.query('COMMIT');
        return summary;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

async function runFastAnomalyDetection(now = new Date()) {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const summary = await detectFastAnomalies(client, now);

        await client.query('COMMIT');
        return summary;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

module.exports = {
    anomalyConfig: config,
    recomputeBaselines,
    detectHourlyAnomalies,
    runHourlyAnomalyDetection,
    detectFastAnomalies,
    runFastAnomalyDetection
};
