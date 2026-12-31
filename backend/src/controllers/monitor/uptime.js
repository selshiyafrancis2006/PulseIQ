const db = require('../../config/db');
const { calculateSlo } = require('../../utils/slo');
const { validateMonitorId } = require('./validation');

const getMonitorUptime = async (req, res) => {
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
            `SELECT
                COUNT(mr.id)::int AS total_checks,
                COUNT(mr.id) FILTER (
                    WHERE mr.status = 'UP'
                )::int AS up_checks
             FROM monitors m
             LEFT JOIN monitor_results mr
                ON mr.monitor_id = m.id
                AND mr.checked_at >= NOW() -
                    ($3 * INTERVAL '1 hour')
            AND mr.in_maintenance = FALSE
             WHERE m.id = $1
               AND m.user_id = $2
             GROUP BY m.id`,
            [Number(id), req.user.id, windows[range]]
        );

        if (!result.rows.length) {
            return res.status(404).json({
                message: 'Monitor not found'
            });
        }

        const { total_checks, up_checks } = result.rows[0];

        const uptime = total_checks === 0
            ? null
            : Number(((up_checks / total_checks) * 100).toFixed(2));



        const selectedRangeCoverageResult = await db.query(
            `WITH monitor_bounds AS (
        SELECT
            GREATEST(
                NOW() - ($3 * INTERVAL '1 hour'),
                m.created_at
            ) AS window_start,
            NOW() AS window_end,
            m.interval_seconds,
            m.created_at
        FROM monitors m
        WHERE m.id = $1
          AND m.user_id = $2
    ),
    checks AS (
        SELECT mr.checked_at, TRUE AS in_window
        FROM monitor_results mr
        CROSS JOIN monitor_bounds b
        WHERE mr.monitor_id = $1
          AND mr.checked_at >= b.window_start
          AND mr.checked_at <= b.window_end
          AND mr.in_maintenance = FALSE

        UNION ALL

        SELECT MAX(mr.checked_at) AS checked_at, FALSE AS in_window
        FROM monitor_results mr
        CROSS JOIN monitor_bounds b
        WHERE mr.monitor_id = $1
          AND mr.checked_at < b.window_start
          AND mr.in_maintenance = FALSE
    ),
    ordered_checks AS (
        SELECT
            checked_at,
            in_window,
            LAG(checked_at) OVER (ORDER BY checked_at) AS previous_check
        FROM checks
        WHERE checked_at IS NOT NULL
    ),
    latest_check AS (
        SELECT MAX(checked_at) AS checked_at
        FROM ordered_checks
    ),
    maintenance_overlap AS (
        SELECT COALESCE(
            SUM(
                EXTRACT(EPOCH FROM (upper(period) - lower(period)))
            ),
            0
        ) AS seconds
        FROM (
            SELECT unnest(
                range_agg(
                    tstzrange(
                        GREATEST(
                            w.starts_at,
                            lc.checked_at
                        ),
                        LEAST(
                            w.ends_at,
                            b.window_end
                        ),
                        '[)'
                    )
                )
            ) AS period
            FROM latest_check lc
            CROSS JOIN monitor_bounds b
            JOIN maintenance_windows w
              ON w.user_id = $2
             AND w.host_id IS NULL AND (w.monitor_id IS NULL OR w.monitor_id = $1)
             AND w.starts_at < b.window_end
             AND w.ends_at > lc.checked_at
            WHERE lc.checked_at IS NOT NULL
        ) merged
    )
    SELECT
        COUNT(*) FILTER (WHERE in_window)::int AS check_count,



        COALESCE(
            BOOL_OR(
                in_window
                AND previous_check >= (
                    SELECT window_start FROM monitor_bounds
                )
                AND (
                    EXTRACT(
                        EPOCH FROM (checked_at - previous_check)
                    ) - COALESCE((
                        SELECT SUM(
                            EXTRACT(
                                EPOCH FROM (
                                    upper(merged.period) - lower(merged.period)
                                )
                            )
                        )
                        FROM unnest((
                            SELECT range_agg(
                                tstzrange(
                                    GREATEST(
                                        w.starts_at,
                                        ordered_checks.previous_check
                                    ),
                                    LEAST(
                                        w.ends_at,
                                        ordered_checks.checked_at
                                    ),
                                    '[)'
                                )
                            )
                            FROM maintenance_windows w
                            WHERE w.user_id = $2
                              AND w.host_id IS NULL AND (
                                  w.monitor_id IS NULL
                                  OR w.monitor_id = $1
                              )
                              AND w.starts_at < ordered_checks.checked_at
                              AND w.ends_at > ordered_checks.previous_check
                        )) AS merged(period)
                    ), 0)
                ) > (
                    SELECT interval_seconds * 3 FROM monitor_bounds
                )
            ),
            FALSE
        ) AS has_gap,

        -- No recent check (ignoring maintenance) means the data is stale.
        COALESCE(
            EXTRACT(
                EPOCH FROM (NOW() - MAX(checked_at))
            ) - (
                SELECT seconds FROM maintenance_overlap
            ) > (
                SELECT interval_seconds * 3 FROM monitor_bounds
            ),
            TRUE
        ) AS is_stale,

        COALESCE(
            (
                EXTRACT(EPOCH FROM (
                    MIN(checked_at) FILTER (WHERE in_window)
                    - (SELECT window_start FROM monitor_bounds)
                ))
                - COALESCE((
                    SELECT SUM(
                        EXTRACT(
                            EPOCH FROM (
                                upper(merged.period) - lower(merged.period)
                            )
                        )
                    )
                    FROM unnest((
                        SELECT range_agg(
                            tstzrange(
                                GREATEST(
                                    w.starts_at,
                                    b.window_start
                                ),
                                LEAST(
                                    w.ends_at,
                                    (
                                        SELECT MIN(oc.checked_at)
                                        FROM ordered_checks oc
                                        WHERE oc.in_window
                                    )
                                ),
                                '[)'
                            )
                        )
                        FROM maintenance_windows w
                        CROSS JOIN monitor_bounds b
                        WHERE w.user_id = $2
                          AND w.host_id IS NULL AND (
                              w.monitor_id IS NULL
                              OR w.monitor_id = $1
                          )
                          AND w.starts_at < (
                              SELECT MIN(oc.checked_at)
                              FROM ordered_checks oc
                              WHERE oc.in_window
                          )
                          AND w.ends_at > b.window_start
                    )) AS merged(period)
                ), 0) > (
                    SELECT interval_seconds * 3
                    FROM monitor_bounds
                )
            ),
            TRUE
        ) AS has_initial_gap

    FROM ordered_checks`,
            [Number(id), req.user.id, windows[range]]
        );


        const {
            check_count: selectedRangeCheckCount,
            has_gap: selectedRangeHasGap,
            is_stale: selectedRangeIsStale,
            has_initial_gap: selectedRangeHasInitialGap
        } = selectedRangeCoverageResult.rows[0];

        const coverage =
    selectedRangeCheckCount === 0 ||
    selectedRangeHasGap ||
    selectedRangeIsStale ||
    selectedRangeHasInitialGap
        ? 'insufficient_data'
        : 'complete';

        const coverageResult = await db.query(
            `WITH bounds AS (
        SELECT
            GREATEST(
                NOW() - (m.slo_window_days * INTERVAL '1 day'),
                m.created_at
            ) AS window_start,
            NOW() AS window_end,
            m.interval_seconds * 3 AS gap_threshold_seconds,
            m.slo_target_percent,
            m.slo_window_days
        FROM monitors m
        WHERE m.id = $1
          AND m.user_id = $2
    ),
    checks AS (
        SELECT mr.checked_at, TRUE AS in_window
        FROM monitor_results mr
        CROSS JOIN bounds b
        WHERE mr.monitor_id = $1
          AND mr.checked_at >= b.window_start
          AND mr.checked_at <= b.window_end
          AND mr.in_maintenance = FALSE

        UNION ALL

        SELECT MAX(mr.checked_at) AS checked_at, FALSE AS in_window
        FROM monitor_results mr
        CROSS JOIN bounds b
        WHERE mr.monitor_id = $1
          AND mr.checked_at < b.window_start
          AND mr.in_maintenance = FALSE
    ),
    ordered_checks AS (
        SELECT
            checked_at,
            in_window,
            LAG(checked_at) OVER (ORDER BY checked_at) AS previous_check
        FROM checks
        WHERE checked_at IS NOT NULL
    ),
    latest_check AS (
        SELECT MAX(checked_at) AS checked_at
        FROM ordered_checks
    ),
    maintenance_overlap AS (
        SELECT COALESCE(
            SUM(
                EXTRACT(
                    EPOCH FROM (
                        upper(merged.period) - lower(merged.period)
                    )
                )
            ),
            0
        ) AS seconds
        FROM (
            SELECT unnest(
                range_agg(
                    tstzrange(
                        GREATEST(
                            w.starts_at,
                            lc.checked_at
                        ),
                        LEAST(
                            w.ends_at,
                            b.window_end
                        ),
                        '[)'
                    )
                )
            ) AS period
            FROM latest_check lc
            CROSS JOIN bounds b
            JOIN maintenance_windows w
              ON w.user_id = $2
             AND w.host_id IS NULL AND (w.monitor_id IS NULL OR w.monitor_id = $1)
             AND w.starts_at < b.window_end
             AND w.ends_at > lc.checked_at
            WHERE lc.checked_at IS NOT NULL
        ) merged
    )
    SELECT
        COUNT(*) FILTER (WHERE in_window)::int AS check_count,
        (SELECT slo_target_percent FROM bounds) AS slo_target_percent,
        (SELECT slo_window_days FROM bounds) AS slo_window_days,

        COALESCE(
            BOOL_OR(
                in_window
                AND previous_check >= (
                    SELECT window_start FROM bounds
                )
                AND (
                    EXTRACT(
                        EPOCH FROM (checked_at - previous_check)
                    ) - COALESCE((
                        SELECT SUM(
                            EXTRACT(
                                EPOCH FROM (
                                    upper(merged.period)
                                    - lower(merged.period)
                                )
                            )
                        )
                        FROM unnest((
                            SELECT range_agg(
                                tstzrange(
                                    GREATEST(
                                        w.starts_at,
                                        ordered_checks.previous_check
                                    ),
                                    LEAST(
                                        w.ends_at,
                                        ordered_checks.checked_at
                                    ),
                                    '[)'
                                )
                            )
                            FROM maintenance_windows w
                            WHERE w.user_id = $2
                              AND w.host_id IS NULL AND (
                                  w.monitor_id IS NULL
                                  OR w.monitor_id = $1
                              )
                              AND w.starts_at < ordered_checks.checked_at
                              AND w.ends_at > ordered_checks.previous_check
                        )) AS merged(period)
                    ), 0) > (
                        SELECT gap_threshold_seconds FROM bounds
                    )
                )
            ),
            FALSE
        ) AS has_gap,

        COALESCE(
            EXTRACT(
                EPOCH FROM (NOW() - MAX(checked_at))
            ) - (
                SELECT seconds FROM maintenance_overlap
            ) > (
                SELECT gap_threshold_seconds FROM bounds
            ),
            TRUE
        ) AS is_stale,

        COALESCE(
            (
                EXTRACT(EPOCH FROM (
                    MIN(checked_at) FILTER (WHERE in_window)
                    - (SELECT window_start FROM bounds)
                ))
                - COALESCE((
                    SELECT SUM(
                        EXTRACT(
                            EPOCH FROM (
                                upper(merged.period)
                                - lower(merged.period)
                            )
                        )
                    )
                    FROM unnest((
                        SELECT range_agg(
                            tstzrange(
                                GREATEST(
                                    w.starts_at,
                                    b.window_start
                                ),
                                LEAST(
                                    w.ends_at,
                                    (
                                        SELECT MIN(oc.checked_at)
                                        FROM ordered_checks oc
                                        WHERE oc.in_window
                                    )
                                ),
                                '[)'
                            )
                        )
                        FROM maintenance_windows w
                        CROSS JOIN bounds b
                        WHERE w.user_id = $2
                          AND w.host_id IS NULL AND (
                              w.monitor_id IS NULL
                              OR w.monitor_id = $1
                          )
                          AND w.starts_at < (
                              SELECT MIN(oc.checked_at)
                              FROM ordered_checks oc
                              WHERE oc.in_window
                          )
                          AND w.ends_at > b.window_start
                    )) AS merged(period)
                ), 0) > (
                    SELECT gap_threshold_seconds FROM bounds
                )
            ),
            TRUE
        ) AS has_initial_gap

    FROM ordered_checks`,
            [Number(id), req.user.id]
        );

        const {
            check_count,
            has_gap,
            is_stale,
            slo_target_percent,
            slo_window_days,
            has_initial_gap
        } = coverageResult.rows[0];



        const monitoringCoverageInsufficient =
    check_count === 0 ||
    has_gap ||
    is_stale ||
    has_initial_gap;


        const eventResult = await db.query(
            `WITH reference_time AS (
        SELECT
            NOW() AS now,
            GREATEST(
                NOW() - (m.slo_window_days * INTERVAL '1 day'),
                m.created_at
            ) AS window_start
        FROM monitors m
        WHERE m.id = $1
          AND m.user_id = $2
    ),
    previous_event AS (
        SELECT me.type, me.created_at
        FROM monitor_events me
        CROSS JOIN reference_time rt
        WHERE me.monitor_id = $1
          AND me.created_at < rt.window_start
        ORDER BY me.created_at DESC
        LIMIT 1
    ),
    window_events AS (
        SELECT me.type, me.created_at
        FROM monitor_events me
        CROSS JOIN reference_time rt
        WHERE me.monitor_id = $1
          AND me.created_at >= rt.window_start
          AND me.created_at <= rt.now
    )
    SELECT
        events.type,
        events.created_at,
        rt.now AS reference_time,
        rt.window_start
    FROM (
        SELECT type, created_at FROM previous_event
        UNION ALL
        SELECT type, created_at FROM window_events
    ) events
    CROSS JOIN reference_time rt
    ORDER BY events.created_at ASC`,
            [Number(id), req.user.id]
        );

        const referenceTime =
    eventResult.rows[0]?.reference_time ?? new Date();

        const windowStart =
    eventResult.rows[0]?.window_start ?? referenceTime;

        // Downtime inside a maintenance window does not spend the error budget.
        const maintenanceResult = await db.query(
            `SELECT w.starts_at, w.ends_at
     FROM maintenance_windows w
     JOIN monitors m
       ON m.user_id = w.user_id
      AND w.host_id IS NULL AND (w.monitor_id IS NULL OR w.monitor_id = m.id)
     WHERE m.id = $1
       AND m.user_id = $2
       AND w.ends_at > $3
       AND w.starts_at < $4`,
            [Number(id), req.user.id, windowStart, referenceTime]
        );

        const sloTargetPercent = Number(slo_target_percent);
        const sloWindowDays = Number(slo_window_days);

        const allowedDowntimeMinutes = Number(
            (
                sloWindowDays *
        24 * 60 *
        (1 - sloTargetPercent / 100)
            ).toFixed(2)
        );

        const slo = monitoringCoverageInsufficient
            ? {
                target_percent: sloTargetPercent,
                window_days: sloWindowDays,
                allowed_downtime_minutes: allowedDowntimeMinutes,
                observed_downtime_minutes: null,
                remaining_budget_minutes: null,
                status: 'insufficient_data'
            }
            : calculateSlo(
                eventResult.rows,
                {
                    targetPercent: sloTargetPercent,
                    windowDays: sloWindowDays,
                    now: referenceTime,
                    windowStart,
                    maintenanceWindows: maintenanceResult.rows
                }
            );


        return res.json({
            uptime,
            range,
            total_checks,
            up_checks,
            coverage,
            slo
        });

    } catch (err) {
        console.error(err);
        return res.status(500).json({
            message: 'Failed to calculate uptime'
        });
    }
};

module.exports = {
    getMonitorUptime
};
