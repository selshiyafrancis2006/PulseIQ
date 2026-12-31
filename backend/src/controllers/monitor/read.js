const db = require('../../config/db');
const { validateMonitorId } = require('./validation');
const { presentMonitor } = require('../../utils/monitorSecrets');

const getMonitors = async (req, res) => {
    try {

        const result = await db.query(
            'SELECT * FROM monitors WHERE user_id = $1 ORDER BY id DESC',
            [req.user.id]
        );

        res.json(result.rows.map((row) => presentMonitor(row, req.actor?.role)));

    } catch (error) {

        console.error(error);

        res.status(500).json({
            message: 'Failed to fetch monitors'
        });

    }
};

const getMonitorById = async (req, res) => {
    const { id } = req.params;

    if (!validateMonitorId(id)) {
        return res.status(400).json({ message: 'Invalid monitor ID' });
    }

    try {
        const result = await db.query(
            'SELECT * FROM monitors WHERE id = $1 AND user_id = $2',
            [Number(id), req.user.id]
        );

        if (!result.rows.length) {
            return res.status(404).json({ message: 'Monitor not found' });
        }

        return res.json(presentMonitor(result.rows[0], req.actor?.role));
    } catch (error) {
        console.error('Fetch monitor failed:', error);
        return res.status(500).json({ message: 'Failed to fetch monitor' });
    }
};

const getMonitorStatus = async (req, res) => {
    try {
        const { tag } = req.query;

        // One index lookup per monitor for its latest result, instead of
        // joining and sorting every monitor_results row (F2).
        const result = await db.query(`
            SELECT
                m.id,
                m.name,
                m.url,
                m.monitor_type,
                m.tags,
                m.interval_seconds,
                m.renotify_minutes,
                m.failure_threshold,
                m.is_active,
                CASE
                    WHEN mr.status IS NULL THEN NULL
                    ELSE COALESCE(mcs.confirmed_status, mr.status)
                END AS status,
                mr.response_time_ms,
                mr.status_code,
                mr.certificate_expires_at,
                mr.certificate_days_remaining,
                mr.checked_at,
                (mw.ends_at IS NOT NULL) AS in_maintenance,
                mw.ends_at AS maintenance_ends_at
            FROM monitors m
            LEFT JOIN LATERAL (
                SELECT MAX(w.ends_at) AS ends_at
                FROM maintenance_windows w
                WHERE w.user_id = m.user_id
                  AND w.host_id IS NULL AND (w.monitor_id IS NULL OR w.monitor_id = m.id)
                  AND NOW() >= w.starts_at
                  AND NOW() < w.ends_at
            ) mw ON TRUE
            LEFT JOIN LATERAL (
                SELECT
                    status,
                    response_time_ms,
                    status_code,
                    certificate_expires_at,
                    certificate_days_remaining,
                    checked_at
                FROM monitor_results
                WHERE monitor_id = m.id
                ORDER BY checked_at DESC, id DESC
                LIMIT 1
            ) mr ON TRUE
            LEFT JOIN monitor_check_state mcs
                ON mcs.monitor_id = m.id
            WHERE m.user_id = $1
              AND ($2::text IS NULL OR m.tags @> ARRAY[$2::text])
            ORDER BY m.id
        `, [req.user.id, tag || null]);

        res.json(result.rows);

    } catch (error) {
        console.error(error);

        res.status(500).json({
            message: 'Failed to fetch monitor status'
        });
    }
};

const getMonitorHistory = async (req, res) => {
    try {
        const { id } = req.params;

        if (!validateMonitorId(id)) {
            return res.status(400).json({
                message: 'Invalid monitor ID'
            });
        }

        const windows = {
            '24h': 24,
            '7d': 168,
            '30d': 720
        };

        const range = req.query.range || '24h';

        if (!Object.hasOwn(windows, range)) {
            return res.status(400).json({
                message: 'Invalid range. Use 24h, 7d, or 30d'
            });
        }
        const result = await db.query(
            `WITH bucketed_results AS (
    SELECT
        mr.id,
        FLOOR(
            EXTRACT(EPOCH FROM (NOW() - mr.checked_at))
            / ($3 * 3600.0 / 200)
        ) AS bucket,
        mr.in_maintenance,
        mr.status,
        mr.response_time_ms,
        mr.status_code,
        mr.dns_time_ms,
        mr.connect_time_ms,
        mr.tls_time_ms,
        mr.ttfb_time_ms,
        mr.download_time_ms,
        mr.error_type,
        mr.error_message,
        mr.certificate_expires_at,
        mr.certificate_days_remaining,
        mr.checked_at
    FROM monitor_results mr
    JOIN monitors m ON mr.monitor_id = m.id
    WHERE mr.monitor_id = $1
      AND m.user_id = $2
      AND mr.checked_at >= NOW() - ($3 * INTERVAL '1 hour')
),
ranked_results AS (
    SELECT
        b.*,
        -- TRUE when any check in the bucket ran during maintenance, so a
        -- short window is not lost by sampling.
        BOOL_OR(b.in_maintenance) OVER (PARTITION BY b.bucket)
            AS had_maintenance,
        -- One sample per bucket. A real check beats a maintenance check, so
        -- planned downtime is not drawn as an outage.
        ROW_NUMBER() OVER (
            PARTITION BY b.bucket
            ORDER BY
                b.in_maintenance,
                CASE WHEN b.status = 'DOWN' THEN 0 ELSE 1 END,
                b.checked_at DESC,
                b.id DESC
        ) AS bucket_rank
    FROM bucketed_results b
)
SELECT
    in_maintenance,
    had_maintenance,
    status,
    response_time_ms,
    status_code,
    dns_time_ms,
    connect_time_ms,
    tls_time_ms,
    ttfb_time_ms,
    download_time_ms,
    error_type,
    error_message,
    certificate_expires_at,
    certificate_days_remaining,
    checked_at
FROM ranked_results
WHERE bucket_rank = 1
ORDER BY checked_at DESC
LIMIT 200`,
            [id, req.user.id, windows[range]]
        );

        res.json(result.rows);

    } catch (error) {
        console.error(error);

        res.status(500).json({
            message: 'Failed to fetch monitor history'
        });
    }
};

module.exports = {
    getMonitors,
    getMonitorById,
    getMonitorStatus,
    getMonitorHistory
};
