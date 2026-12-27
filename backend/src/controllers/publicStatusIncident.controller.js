const db = require('../config/db');
const { loadRecentIncidents, loadIncidentHistory } = require('../services/statusPageIncidents');

async function findPublicPage(slug) {
    const result = await db.query(
        'SELECT id, title FROM status_pages WHERE slug = $1 AND is_public = TRUE',
        [slug]
    );
    return result.rows[0];
}

async function getPublicIncidents(req, res) {
    try {
        const page = await findPublicPage(req.params.slug);
        if (!page) {
            return res.status(404).json({ message: 'Status page not found' });
        }

        res.set('Cache-Control', 'no-store');
        return res.json(await loadRecentIncidents(page.id));
    } catch (err) {
        console.error('Public incidents error:', err);
        return res.status(500).json({ message: 'Failed to load public incidents' });
    }
}

async function getPublicHistory(req, res) {
    const requested = req.query.page === undefined ? '1' : String(req.query.page);
    if (!/^[1-9]\d{0,4}$/.test(requested)) {
        return res.status(400).json({ message: 'page must be a positive integer' });
    }

    try {
        const page = await findPublicPage(req.params.slug);
        if (!page) {
            return res.status(404).json({ message: 'Status page not found' });
        }

        res.set('Cache-Control', 'no-store');
        return res.json({
            title: page.title,
            ...await loadIncidentHistory(page.id, Number(requested))
        });
    } catch (err) {
        console.error('Public incident history error:', err);
        return res.status(500).json({ message: 'Failed to load incident history' });
    }
}

module.exports = { getPublicIncidents, getPublicHistory };
