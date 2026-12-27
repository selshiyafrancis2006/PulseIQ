const db = require('../config/db');

// Open incidents are always listed. Resolved ones only while they are recent;
// older ones are in the paginated history.
const HISTORY_DAYS = 14;
const MAX_RESOLVED = 20;
const PAGE_SIZE = 10;

// Public incident fields. Affected services use their public names and only
// include services that are still on the page.
const SELECT_PUBLIC_INCIDENT = `
    SELECT
        i.id, i.title, i.impact, i.status,
        i.created_at, i.updated_at, i.resolved_at,
        COALESCE((
            SELECT jsonb_agg(
                jsonb_build_object(
                    'id', u.id,
                    'status', u.status,
                    'message', u.message,
                    'created_at', u.created_at
                ) ORDER BY u.created_at ASC, u.id ASC
            )
            FROM status_page_incident_updates u
            WHERE u.incident_id = i.id
        ), '[]'::jsonb) AS updates,
        COALESCE((
            SELECT jsonb_agg(
                jsonb_build_object('id', m.id, 'name', COALESCE(spm.display_name, m.name))
                ORDER BY spm.position, COALESCE(spm.display_name, m.name)
            )
            FROM status_page_incident_monitors im
            JOIN monitors m ON m.id = im.monitor_id AND m.is_active = TRUE
            JOIN status_page_monitors spm
              ON spm.monitor_id = im.monitor_id
             AND spm.status_page_id = i.status_page_id
            WHERE im.incident_id = i.id
        ), '[]'::jsonb) AS affected_monitors
    FROM status_page_incidents i`;

async function loadRecentIncidents(pageId) {
    const result = await db.query(
        `${SELECT_PUBLIC_INCIDENT}
         WHERE i.status_page_id = $1
           AND (
                i.status <> 'resolved'
                OR i.id IN (
                    SELECT id
                    FROM status_page_incidents
                    WHERE status_page_id = $1
                      AND resolved_at >= NOW() - ($2::int * INTERVAL '1 day')
                    ORDER BY resolved_at DESC, id DESC
                    LIMIT $3
                )
           )
         ORDER BY
            CASE WHEN i.status = 'resolved' THEN 1 ELSE 0 END,
            COALESCE(i.resolved_at, i.updated_at) DESC, i.id DESC`,
        [pageId, HISTORY_DAYS, MAX_RESOLVED]
    );

    return { incidents: result.rows, history_days: HISTORY_DAYS };
}

// Every resolved incident, newest first.
async function loadIncidentHistory(pageId, pageNumber) {
    const count = await db.query(
        `SELECT COUNT(*)::int AS total FROM status_page_incidents
         WHERE status_page_id = $1 AND status = 'resolved'`,
        [pageId]
    );
    const result = await db.query(
        `${SELECT_PUBLIC_INCIDENT}
         WHERE i.status_page_id = $1 AND i.status = 'resolved'
         ORDER BY i.resolved_at DESC, i.id DESC
         LIMIT $2 OFFSET $3`,
        [pageId, PAGE_SIZE, (pageNumber - 1) * PAGE_SIZE]
    );

    return {
        incidents: result.rows,
        page: pageNumber,
        total_pages: Math.max(1, Math.ceil(count.rows[0].total / PAGE_SIZE))
    };
}

module.exports = { loadRecentIncidents, loadIncidentHistory, PAGE_SIZE };
