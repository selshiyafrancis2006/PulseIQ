const db = require('../config/db');
const { getOverallStatus } = require('./statusPageStatus');
const { loadUptime } = require('./statusPageUptime');
const { loadResponseTimes } = require('./statusPageResponseTimes');
const { subscriptionsAvailable } = require('./statusPageSubscribers');

const MAX_UPCOMING_WINDOWS = 10;

// Active and upcoming maintenance windows that touch at least one monitor on
// this page. A window without a monitor covers all of them. The reason is
// internal free text, so it is deliberately not selected for the public page.
async function loadPublicMaintenance(pageId) {
    const result = await db.query(
        `SELECT
            w.id,
            w.starts_at,
            w.ends_at,
            (NOW() >= w.starts_at) AS is_active,
            m.id AS monitor_id,
            COALESCE(spm.display_name, m.name) AS monitor_name
         FROM status_pages sp
         JOIN status_page_monitors spm ON spm.status_page_id = sp.id
         JOIN monitors m ON m.id = spm.monitor_id AND m.is_active = TRUE
         JOIN maintenance_windows w
           ON w.user_id = sp.user_id
          AND w.host_id IS NULL AND (w.monitor_id IS NULL OR w.monitor_id = m.id)
         WHERE sp.id = $1
           AND w.ends_at > NOW()
         ORDER BY w.starts_at, w.id, spm.position, monitor_name`,
        [pageId]
    );

    const windows = new Map();
    // monitor id -> latest end of the windows covering it right now
    const inMaintenance = new Map();

    for (const row of result.rows) {
        if (!windows.has(row.id)) {
            windows.set(row.id, {
                starts_at: row.starts_at,
                ends_at: row.ends_at,
                is_active: row.is_active,
                monitors: []
            });
        }

        windows.get(row.id).monitors.push(row.monitor_name);

        if (row.is_active) {
            const current = inMaintenance.get(row.monitor_id);

            if (!current || row.ends_at > current) {
                inMaintenance.set(row.monitor_id, row.ends_at);
            }
        }
    }

    const list = (active) => [...windows.values()]
        .filter(window => window.is_active === active)
        .map(({ is_active, ...window }) => window);

    return {
        inMaintenance,
        active: list(true),
        upcoming: list(false).slice(0, MAX_UPCOMING_WINDOWS)
    };
}

// Everything a visitor sees above the incident history. `page` is a row of
// status_pages; the caller decides whether the visitor may see it.
async function buildPageView(page) {
    const result = await db.query(
        `SELECT
            m.id AS monitor_id,
            COALESCE(spm.display_name, m.name) AS monitor_name,
            spm.group_name,
            CASE
                WHEN mr.status IS NULL OR mr.checked_at <
                    NOW() - (
                        GREATEST(60, COALESCE(m.interval_seconds, 30) * 2)
                        * INTERVAL '1 second'
                    )
                THEN NULL
                ELSE COALESCE(mcs.confirmed_status, mr.status)
            END AS status,
            CASE
                WHEN mr.checked_at >=
                    NOW() - (
                        GREATEST(60, COALESCE(m.interval_seconds, 30) * 2)
                        * INTERVAL '1 second'
                    )
                THEN mr.response_time_ms
                ELSE NULL
            END AS response_time_ms,
            mr.checked_at
         FROM status_page_monitors spm
         JOIN monitors m ON m.id = spm.monitor_id AND m.is_active = TRUE
         LEFT JOIN LATERAL (
            SELECT status, response_time_ms, checked_at
            FROM monitor_results
            WHERE monitor_id = m.id
            ORDER BY checked_at DESC
            LIMIT 1
                      ) mr ON TRUE
         LEFT JOIN monitor_check_state mcs
            ON mcs.monitor_id = m.id
         WHERE spm.status_page_id = $1
         ORDER BY spm.position, monitor_name`,
        [page.id]
    );

    const maintenance = await loadPublicMaintenance(page.id);
    const uptime = await loadUptime(result.rows.map(row => row.monitor_id));
    const responseTimes = page.show_response_times
        ? await loadResponseTimes(result.rows.map(row => row.monitor_id))
        : null;
    const monitors = result.rows.map(row => {
        const until = maintenance.inMaintenance.get(row.monitor_id);

        return {
            id: row.monitor_id,
            name: row.monitor_name,
            group: row.group_name,
            status: until ? 'MAINTENANCE' : row.status || 'UNKNOWN',
            response_time_ms: until ? null : row.response_time_ms,
            checked_at: row.checked_at,
            maintenance_ends_at: until || null,
            uptime: uptime.get(row.monitor_id),
            ...(responseTimes && { response_times: responseTimes.get(row.monitor_id) })
        };
    });

    const openIncidents = await db.query(
        `SELECT impact FROM status_page_incidents
         WHERE status_page_id = $1 AND status <> 'resolved'`,
        [page.id]
    );

    return {
        title: page.title,
        description: page.description,
        slug: page.slug,
        logo_url: page.logo_url,
        accent_color: page.accent_color,
        support_url: page.support_url,
        subscriptions_enabled: Boolean(page.allow_subscribers) && subscriptionsAvailable(),
        overall_status: getOverallStatus(
            monitors.map(monitor => monitor.status),
            openIncidents.rows.map(row => row.impact)
        ),
        monitors,
        maintenance: {
            active: maintenance.active,
            upcoming: maintenance.upcoming
        }
    };
}

module.exports = { buildPageView };
