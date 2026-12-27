const db = require('../config/db');
const { loadRecentIncidents, loadIncidentHistory } = require('../services/statusPageIncidents');
const { cached } = require('../services/statusPageCache');
const { buildFeed } = require('../services/statusPageFeed');
const subscribers = require('../services/statusPageSubscribers');
const { publicAppUrl } = require('../utils/publicAppUrl');

async function findPublicPage(slug) {
    const result = await db.query(
        `SELECT id, slug, title, description, logo_url, accent_color, allow_subscribers
         FROM status_pages WHERE slug = $1 AND is_public = TRUE`,
        [slug]
    );
    return result.rows[0];
}

// Loads something for a published page through the short cache and sends it.
// `load` is only called when the page exists.
function publicRoute(failure, keyFor, load, send = (res, body) => res.json(body)) {
    return async (req, res) => {
        try {
            const body = await cached(keyFor(req), async () => {
                const page = await findPublicPage(req.params.slug);
                return page ? load(page, req) : null;
            });
            if (!body) {
                return res.status(404).json({ message: 'Status page not found' });
            }

            res.set('Cache-Control', 'no-store');
            return send(res, body);
        } catch (err) {
            console.error(`${failure}:`, err);
            return res.status(500).json({ message: failure });
        }
    };
}

const getPublicIncidents = publicRoute(
    'Failed to load public incidents',
    req => `incidents:${req.params.slug}`,
    page => loadRecentIncidents(page.id)
);

const historyPage = publicRoute(
    'Failed to load incident history',
    req => `history:${req.params.slug}:${req.query.page || 1}`,
    async (page, req) => ({
        title: page.title,
        logo_url: page.logo_url,
        accent_color: page.accent_color,
        ...await loadIncidentHistory(page.id, Number(req.query.page || 1))
    })
);

function getPublicHistory(req, res) {
    const requested = req.query.page === undefined ? '1' : String(req.query.page);
    if (!/^[1-9]\d{0,4}$/.test(requested)) {
        return res.status(400).json({ message: 'page must be a positive integer' });
    }
    return historyPage(req, res);
}

const getPublicFeed = publicRoute(
    'Failed to load the feed',
    req => `feed:${req.params.slug}`,
    async (page) => buildFeed(page, (await loadRecentIncidents(page.id)).incidents, publicAppUrl()),
    (res, feed) => res.type('application/rss+xml').send(feed)
);

async function postSubscribe(req, res) {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (email.length > 254 || !/^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/.test(email)) {
        return res.status(400).json({ message: 'Enter a valid email address' });
    }

    try {
        const page = await findPublicPage(req.params.slug);
        if (!page || !page.allow_subscribers || !subscribers.subscriptionsAvailable()) {
            return res.status(404).json({ message: 'Email updates are not available for this page' });
        }
        await subscribers.subscribe(page, email);
        return res.status(202).json({
            message: 'If that address is not already subscribed, a confirmation email is on its way.'
        });
    } catch (err) {
        console.error('Subscribe error:', err);
        return res.status(500).json({ message: 'Failed to subscribe' });
    }
}

// Confirm and unsubscribe are POSTs, so a mail scanner that opens every link
// in an email changes nothing.
const tokenRoute = (action, done, invalid) => async (req, res) => {
    try {
        return await action(req.body?.token)
            ? res.json({ message: done })
            : res.status(400).json({ message: invalid });
    } catch (err) {
        console.error('Subscription link error:', err);
        return res.status(500).json({ message: 'Something went wrong. Try the link again.' });
    }
};

const postConfirm = tokenRoute(subscribers.confirm,
    'Your subscription is confirmed.',
    'This confirmation link is invalid or has expired. Subscribe again.');
const postUnsubscribe = tokenRoute(subscribers.unsubscribe,
    'You are unsubscribed.',
    'This unsubscribe link is invalid.');

module.exports = {
    getPublicIncidents, getPublicHistory, getPublicFeed,
    postSubscribe, postConfirm, postUnsubscribe
};
