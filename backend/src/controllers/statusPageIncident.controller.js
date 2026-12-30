const db = require('../config/db');
const { queueIncidentEmails } = require('../services/statusPageSubscribers');

const IMPACTS = ['minor', 'major', 'critical'];
const STATUSES = ['investigating', 'identified', 'monitoring', 'resolved'];

async function getIncidents(req, res) {
    try {
        const result = await db.query(
            `SELECT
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
                        jsonb_build_object('id', m.id, 'name', m.name)
                        ORDER BY m.name
                    )
                    FROM status_page_incident_monitors im
                    JOIN monitors m ON m.id = im.monitor_id
                    JOIN status_page_monitors spm
                      ON spm.monitor_id = im.monitor_id
                     AND spm.status_page_id = i.status_page_id
                    WHERE im.incident_id = i.id
                ), '[]'::jsonb) AS affected_monitors
             FROM status_page_incidents i
             JOIN status_pages sp ON sp.id = i.status_page_id
             WHERE sp.user_id = $1
             ORDER BY
                CASE WHEN i.status = 'resolved' THEN 1 ELSE 0 END,
                COALESCE(i.resolved_at, i.updated_at) DESC, i.id DESC`,
            [req.user.id]
        );

        return res.json({ incidents: result.rows });
    } catch (err) {
        console.error('Load incidents error:', err);
        return res.status(500).json({ message: 'Failed to load incidents' });
    }
}

async function createIncident(req, res) {
    const body = req.body || {};
    const title = body.title;
    const impact = body.impact;
    const message = body.message;
    const monitorIds = body.monitor_ids === undefined ? [] : body.monitor_ids;

    if (typeof title !== 'string' || !title.trim() || title.trim().length > 160) {
        return res.status(400).json({ message: 'title must be 1-160 characters' });
    }
    if (!IMPACTS.includes(impact)) {
        return res.status(400).json({ message: 'impact must be minor, major, or critical' });
    }
    if (typeof message !== 'string' || !message.trim() || message.trim().length > 5000) {
        return res.status(400).json({ message: 'message must be 1-5000 characters' });
    }
    if (!Array.isArray(monitorIds) || monitorIds.length > 100 ||
        monitorIds.some(id => !Number.isSafeInteger(id) || id <= 0 || id > 2147483647) ||
        new Set(monitorIds).size !== monitorIds.length) {
        return res.status(400).json({ message: 'monitor_ids must contain unique positive integer IDs' });
    }

    let client;
    try {
        client = await db.connect();
        await client.query('BEGIN');

        const page = await client.query(
            'SELECT id FROM status_pages WHERE user_id = $1 FOR UPDATE',
            [req.user.id]
        );

        if (!page.rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ message: 'Create a status page before announcing incidents' });
        }

        if (monitorIds.length) {
            const onPage = await client.query(
                `SELECT spm.monitor_id
                 FROM status_page_monitors spm
                 JOIN monitors m ON m.id = spm.monitor_id
                 WHERE spm.status_page_id = $1
                   AND m.user_id = $2
                   AND spm.monitor_id = ANY($3::int[])`,
                [page.rows[0].id, req.user.id, monitorIds]
            );

            if (onPage.rows.length !== monitorIds.length) {
                await client.query('ROLLBACK');
                return res.status(400).json({ message: 'Affected monitors must be ones shown on your status page' });
            }
        }

        const incident = await client.query(
            `INSERT INTO status_page_incidents (status_page_id, title, impact)
             VALUES ($1, $2, $3)
             RETURNING id, title, impact, status, created_at, updated_at, resolved_at`,
            [page.rows[0].id, title.trim(), impact]
        );

        const incidentId = incident.rows[0].id;

        await client.query(
            `INSERT INTO status_page_incident_updates (incident_id, status, message)
             VALUES ($1, 'investigating', $2)`,
            [incidentId, message.trim()]
        );

        for (const monitorId of monitorIds) {
            await client.query(
                `INSERT INTO status_page_incident_monitors (incident_id, monitor_id)
                 VALUES ($1, $2)`,
                [incidentId, monitorId]
            );
        }

        await queueIncidentEmails(client, page.rows[0].id, incidentId,
            { status: 'investigating', message: message.trim() });

        await client.query('COMMIT');
        return res.status(201).json({
            incident: incident.rows[0],
            monitor_ids: monitorIds
        });
    } catch (err) {
        if (client) { try { await client.query('ROLLBACK'); } catch (_) {} }
        console.error('Create incident error:', err);
        return res.status(500).json({ message: 'Failed to create incident' });
    } finally {
        if (client) client.release();
    }
}

async function addIncidentUpdate(req, res) {
    const incidentId = req.params.id;
    const { status, message } = req.body || {};

    if (!/^[1-9]\d*$/.test(String(incidentId))) {
        return res.status(400).json({ message: 'Invalid incident ID' });
    }
    if (!STATUSES.includes(status)) {
        return res.status(400).json({ message: 'Invalid incident status' });
    }
    if (typeof message !== 'string' || !message.trim() || message.trim().length > 5000) {
        return res.status(400).json({ message: 'message must be 1-5000 characters' });
    }

    let client;
    try {
        client = await db.connect();
        await client.query('BEGIN');

        const owned = await client.query(
            `SELECT i.id, i.status, i.status_page_id
             FROM status_page_incidents i
             JOIN status_pages sp ON sp.id = i.status_page_id
             WHERE i.id = $1 AND sp.user_id = $2
             FOR UPDATE OF i`,
            [incidentId, req.user.id]
        );

        if (!owned.rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ message: 'Incident not found' });
        }

        if (owned.rows[0].status === 'resolved' && status !== 'investigating') {
            await client.query('ROLLBACK');
            return res.status(409).json({
                message: 'A resolved incident can only be reopened as investigating'
            });
        }

        // $1 is cast to varchar in both places. Without the casts Postgres
        // infers varchar for the column and text for the comparison and
        // rejects the query ("inconsistent types deduced for parameter $1").
        const updated = await client.query(
            `UPDATE status_page_incidents
             SET status = $1::varchar,
                 updated_at = NOW(),
                 resolved_at = CASE WHEN $1::varchar = 'resolved' THEN NOW() ELSE NULL END
             WHERE id = $2
             RETURNING id, title, impact, status, created_at, updated_at, resolved_at`,
            [status, incidentId]
        );

        const history = await client.query(
            `INSERT INTO status_page_incident_updates (incident_id, status, message)
             VALUES ($1, $2, $3)
             RETURNING id, status, message, created_at`,
            [incidentId, status, message.trim()]
        );

        await queueIncidentEmails(client, owned.rows[0].status_page_id, incidentId,
            { status, message: message.trim() });

        await client.query('COMMIT');
        return res.status(201).json({
            incident: updated.rows[0],
            update: history.rows[0]
        });
    } catch (err) {
        if (client) { try { await client.query('ROLLBACK'); } catch (_) {} }
        console.error('Incident update error:', err);
        return res.status(500).json({ message: 'Failed to update incident' });
    } finally {
        if (client) client.release();
    }
}

const isId = value => /^[1-9]\d{0,17}$/.test(String(value));

const isText = (value, max) =>
    typeof value === 'string' && Boolean(value.trim()) && value.trim().length <= max;

// Runs `work` in a transaction holding a lock on an incident the user owns.
// `work` returns [status, body]; anything from 400 up is rolled back.
async function withOwnIncident(req, res, failure, work) {
    if (!isId(req.params.id)) {
        return res.status(400).json({ message: 'Invalid incident ID' });
    }

    let client;
    try {
        client = await db.connect();
        await client.query('BEGIN');

        const owned = await client.query(
            `SELECT i.id, i.status_page_id
             FROM status_page_incidents i
             JOIN status_pages sp ON sp.id = i.status_page_id
             WHERE i.id = $1 AND sp.user_id = $2
             FOR UPDATE OF i`,
            [req.params.id, req.user.id]
        );

        const [status, body] = owned.rows.length
            ? await work(client, owned.rows[0])
            : [404, { message: 'Incident not found' }];

        await client.query(status < 400 ? 'COMMIT' : 'ROLLBACK');
        return res.status(status).json(body);
    } catch (err) {
        if (client) { try { await client.query('ROLLBACK'); } catch (_) {} }
        console.error(`${failure}:`, err);
        return res.status(500).json({ message: failure });
    } finally {
        if (client) client.release();
    }
}

async function editIncident(req, res) {
    const { title, impact, monitor_ids: monitorIds } = req.body || {};

    if (!isText(title, 160)) {
        return res.status(400).json({ message: 'title must be 1-160 characters' });
    }
    if (!IMPACTS.includes(impact)) {
        return res.status(400).json({ message: 'impact must be minor, major, or critical' });
    }
    if (monitorIds !== undefined && (!Array.isArray(monitorIds) || monitorIds.length > 100 ||
        monitorIds.some(id => !Number.isSafeInteger(id) || id <= 0 || id > 2147483647) ||
        new Set(monitorIds).size !== monitorIds.length)) {
        return res.status(400).json({ message: 'monitor_ids must contain unique positive integer IDs' });
    }

    return withOwnIncident(req, res, 'Failed to edit incident', async (client, incident) => {
        if (monitorIds !== undefined) {
            const onPage = await client.query(
                `SELECT monitor_id FROM status_page_monitors
                 WHERE status_page_id = $1 AND monitor_id = ANY($2::int[])`,
                [incident.status_page_id, monitorIds]
            );
            if (onPage.rows.length !== monitorIds.length) {
                return [400, { message: 'Affected monitors must be ones shown on your status page' }];
            }

            // Links to services that have left the page are hidden, not editable,
            // so they are kept.
            await client.query(
                `DELETE FROM status_page_incident_monitors
                 WHERE incident_id = $1 AND monitor_id IN (
                    SELECT monitor_id FROM status_page_monitors WHERE status_page_id = $2
                 )`,
                [incident.id, incident.status_page_id]
            );
            await client.query(
                `INSERT INTO status_page_incident_monitors (incident_id, monitor_id)
                 SELECT $1, unnest($2::int[])`,
                [incident.id, monitorIds]
            );
        }

        const updated = await client.query(
            `UPDATE status_page_incidents
             SET title = $1, impact = $2, updated_at = NOW()
             WHERE id = $3
             RETURNING id, title, impact, status, created_at, updated_at, resolved_at`,
            [title.trim(), impact, incident.id]
        );
        return [200, { incident: updated.rows[0] }];
    });
}

async function deleteIncident(req, res) {
    return withOwnIncident(req, res, 'Failed to delete incident', async (client, incident) => {
        await client.query('DELETE FROM status_page_incidents WHERE id = $1', [incident.id]);
        return [200, { deleted: true }];
    });
}

async function editIncidentUpdate(req, res) {
    const { message } = req.body || {};

    if (!isId(req.params.updateId)) {
        return res.status(400).json({ message: 'Invalid update ID' });
    }
    if (!isText(message, 5000)) {
        return res.status(400).json({ message: 'message must be 1-5000 characters' });
    }

    return withOwnIncident(req, res, 'Failed to edit update', async (client, incident) => {
        const updated = await client.query(
            `UPDATE status_page_incident_updates SET message = $1
             WHERE id = $2 AND incident_id = $3
             RETURNING id, status, message, created_at`,
            [message.trim(), req.params.updateId, incident.id]
        );
        if (!updated.rows.length) return [404, { message: 'Update not found' }];

        await client.query(
            'UPDATE status_page_incidents SET updated_at = NOW() WHERE id = $1',
            [incident.id]
        );
        return [200, { update: updated.rows[0] }];
    });
}

async function deleteIncidentUpdate(req, res) {
    if (!isId(req.params.updateId)) {
        return res.status(400).json({ message: 'Invalid update ID' });
    }

    return withOwnIncident(req, res, 'Failed to delete update', async (client, incident) => {
        const updates = await client.query(
            `SELECT id, status, created_at FROM status_page_incident_updates
             WHERE incident_id = $1 ORDER BY created_at DESC, id DESC`,
            [incident.id]
        );
        const remaining = updates.rows.filter(
            update => String(update.id) !== String(req.params.updateId)
        );

        if (remaining.length === updates.rows.length) {
            return [404, { message: 'Update not found' }];
        }
        if (!remaining.length) {
            return [409, { message: 'An incident needs at least one update. Delete the incident instead.' }];
        }

        await client.query(
            'DELETE FROM status_page_incident_updates WHERE id = $1',
            [req.params.updateId]
        );

        // The incident takes the status of the latest update that is left.
        const [latest] = remaining;
        const updated = await client.query(
            `UPDATE status_page_incidents
             SET status = $1::varchar,
                 resolved_at = CASE WHEN $1::varchar = 'resolved' THEN $2::timestamptz END,
                 updated_at = NOW()
             WHERE id = $3
             RETURNING id, title, impact, status, created_at, updated_at, resolved_at`,
            [latest.status, latest.created_at, incident.id]
        );
        return [200, { incident: updated.rows[0] }];
    });
}

module.exports = {
    getIncidents,
    createIncident,
    addIncidentUpdate,
    editIncident,
    deleteIncident,
    editIncidentUpdate,
    deleteIncidentUpdate
};