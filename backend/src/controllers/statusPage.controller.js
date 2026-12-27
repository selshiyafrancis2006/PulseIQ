const crypto = require('crypto');
const db = require('../config/db');
const { getSlugError } = require('../services/statusPageSlug');
const { buildPageView } = require('../services/statusPageView');
const { loadRecentIncidents } = require('../services/statusPageIncidents');

const PAGE_FIELDS = 'id, slug, title, description, is_public';

function makeSlug() {
    return crypto.randomBytes(12).toString('hex');
}

async function loadServices(client, pageId) {
    const result = await client.query(
        `SELECT spm.monitor_id AS id, spm.display_name, spm.group_name
         FROM status_page_monitors spm
         JOIN monitors m ON m.id = spm.monitor_id
         WHERE spm.status_page_id = $1
         ORDER BY spm.position, COALESCE(spm.display_name, m.name), spm.monitor_id`,
        [pageId]
    );
    return result.rows;
}

async function findOwnPage(userId) {
    const result = await db.query(
        `SELECT ${PAGE_FIELDS} FROM status_pages WHERE user_id = $1`,
        [userId]
    );
    return result.rows[0] || null;
}

async function getConfig(req, res) {
    try {
        const page = await findOwnPage(req.user.id);
        const monitors = page ? await loadServices(db, page.id) : [];

        return res.json({
            page,
            monitor_ids: monitors.map(monitor => monitor.id),
            monitors
        });
    } catch (err) {
        console.error('Status-page config error:', err);
        return res.status(500).json({ message: 'Failed to load status-page configuration' });
    }
}

// What the public page will show, whether or not it is published yet.
async function getPreview(req, res) {
    try {
        const page = await findOwnPage(req.user.id);
        if (!page) {
            return res.status(404).json({ message: 'Save your status page before previewing it' });
        }

        res.set('Cache-Control', 'no-store');
        return res.json({
            ...await buildPageView(page),
            ...await loadRecentIncidents(page.id),
            is_public: page.is_public
        });
    } catch (err) {
        console.error('Status-page preview error:', err);
        return res.status(500).json({ message: 'Failed to load the preview' });
    }
}

const isOptionalName = (value, max) =>
    value === undefined || value === null ||
    (typeof value === 'string' && value.trim().length <= max);

const areValidIds = ids =>
    ids.length <= 100 &&
    ids.every(id => Number.isSafeInteger(id) && id > 0) &&
    new Set(ids).size === ids.length;

// The services in display order. `monitors` carries public names and groups;
// `monitor_ids` alone keeps whatever is already saved for each service.
function parseServices(body) {
    if (body.monitors === undefined) {
        const ids = body.monitor_ids === undefined ? [] : body.monitor_ids;
        if (!Array.isArray(ids) || !areValidIds(ids)) {
            return { error: 'monitor_ids must be unique positive integer IDs' };
        }
        return { ids, details: null };
    }

    const list = body.monitors;
    if (!Array.isArray(list) || list.some(item => !item || typeof item !== 'object') ||
        !areValidIds(list.map(item => item.id))) {
        return { error: 'monitors must be a list with unique positive integer IDs' };
    }
    if (list.some(item => !isOptionalName(item.display_name, 80))) {
        return { error: 'display_name must be at most 80 characters' };
    }
    if (list.some(item => !isOptionalName(item.group_name, 60))) {
        return { error: 'group_name must be at most 60 characters' };
    }

    return {
        ids: list.map(item => item.id),
        details: new Map(list.map(item => [item.id, {
            display_name: item.display_name?.trim() || null,
            group_name: item.group_name?.trim() || null
        }]))
    };
}

async function updateConfig(req, res) {
    const body = req.body || {};
    const { title, description = '', is_public = false } = body;

    if (typeof title !== 'string' || !title.trim() || title.trim().length > 120) {
        return res.status(400).json({ message: 'title must be 1–120 characters' });
    }
    if (typeof description !== 'string' || description.length > 500) {
        return res.status(400).json({ message: 'description must be at most 500 characters' });
    }
    if (typeof is_public !== 'boolean') {
        return res.status(400).json({ message: 'is_public must be a boolean' });
    }
    if (body.slug !== undefined && typeof body.slug !== 'string') {
        return res.status(400).json({ message: 'slug must be a string' });
    }
    const services = parseServices(body);
    if (services.error) {
        return res.status(400).json({ message: services.error });
    }

    const client = await db.connect();
    const fail = async (status, message) => {
        await client.query('ROLLBACK');
        return res.status(status).json({ message });
    };

    try {
        await client.query('BEGIN');

        const owned = await client.query(
            'SELECT id FROM monitors WHERE user_id = $1 AND id = ANY($2::int[])',
            [req.user.id, services.ids]
        );
        if (owned.rows.length !== services.ids.length) {
            return await fail(400, 'One or more selected monitors do not belong to this account');
        }

        const existing = await client.query(
            'SELECT id, slug FROM status_pages WHERE user_id = $1 FOR UPDATE',
            [req.user.id]
        );
        const current = existing.rows[0];

        // An empty value keeps the current address (or generates the first one).
        const requested = (body.slug || '').trim().toLowerCase();
        if (requested && requested !== current?.slug) {
            const slugError = getSlugError(requested);
            if (slugError) return await fail(400, slugError);
        }
        const slug = requested || current?.slug || makeSlug();

        const saved = current
            ? await client.query(
                `UPDATE status_pages
                 SET title = $1, description = $2, is_public = $3, slug = $4, updated_at = NOW()
                 WHERE user_id = $5
                 RETURNING ${PAGE_FIELDS}`,
                [title.trim(), description, is_public, slug, req.user.id]
            )
            : await client.query(
                `INSERT INTO status_pages (user_id, slug, title, description, is_public)
                 VALUES ($1, $2, $3, $4, $5)
                 RETURNING ${PAGE_FIELDS}`,
                [req.user.id, slug, title.trim(), description, is_public]
            );
        const page = saved.rows[0];

        const previous = new Map(
            (await loadServices(client, page.id)).map(service => [service.id, service])
        );
        await client.query(
            'DELETE FROM status_page_monitors WHERE status_page_id = $1',
            [page.id]
        );

        for (const [position, monitorId] of services.ids.entries()) {
            const names = (services.details || previous).get(monitorId);
            await client.query(
                `INSERT INTO status_page_monitors
                    (status_page_id, monitor_id, display_name, group_name, position)
                 VALUES ($1, $2, $3, $4, $5)`,
                [page.id, monitorId, names?.display_name || null, names?.group_name || null, position]
            );
        }

        const monitors = await loadServices(client, page.id);
        await client.query('COMMIT');
        return res.json({ page, monitor_ids: services.ids, monitors });
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        if (err.code === '23505' && /slug/.test(err.constraint || '')) {
            return res.status(409).json({ message: 'That page address is already taken' });
        }
        console.error('Status-page update error:', err);
        return res.status(500).json({ message: 'Failed to save status-page configuration' });
    } finally {
        client.release();
    }
}

async function getPublicPage(req, res) {
    try {
        const result = await db.query(
            `SELECT ${PAGE_FIELDS} FROM status_pages
             WHERE slug = $1 AND is_public = TRUE`,
            [req.params.slug]
        );
        if (!result.rows.length) {
            return res.status(404).json({ message: 'Status page not found' });
        }

        const view = await buildPageView(result.rows[0]);
        res.set('Cache-Control', 'no-store');
        return res.json(view);
    } catch (err) {
        console.error('Public status-page error:', err);
        return res.status(500).json({ message: 'Failed to load public status page' });
    }
}

module.exports = { getConfig, getPreview, updateConfig, getPublicPage };
