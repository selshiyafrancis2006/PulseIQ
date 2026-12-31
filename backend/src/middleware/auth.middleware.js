const jwt = require('jsonwebtoken');

const JWT_SECRET = require('../config/jwt');
const { runAsTenant } = require('../config/tenant');
const { findSession } = require('../services/session.service');
const { CSRF_HEADER, readSessionCookie } = require('../utils/sessionCookie');

// A viewer may only read, apart from these: their own password and account, and
// the alert rule preview, which saves nothing.
const VIEWER_WRITES = [
    'POST /api/account/password',
    'DELETE /api/account',
    'POST /api/account/2fa/setup',
    'POST /api/account/2fa/enable',
    'POST /api/account/2fa/disable',
    'POST /api/alert-rules/preview'
];

const viewerMay = (req) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;

    // Express matches paths without regard to case or a trailing slash.
    const path = req.originalUrl.split('?')[0].replace(/\/+$/, '').toLowerCase();
    return VIEWER_WRITES.includes(`${req.method} ${path}`);
};

const authenticate = async (req, res, next) => {
    // API clients send a Bearer header; the web app relies on its cookie.
    const authHeader = req.headers.authorization;
    let token;

    if (authHeader) {
        const match = authHeader.match(/^Bearer\s+(\S+)$/i);
        if (!match) return res.status(401).json({ error: 'Invalid token' });
        token = match[1];
    } else {
        token = readSessionCookie(req);
        if (!token) return res.status(401).json({ error: 'Access denied' });

        // A browser sends the cookie by itself, so a change also needs proof
        // that the web app made the request.
        if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !req.headers[CSRF_HEADER]) {
            return res.status(403).json({ error: `Missing ${CSRF_HEADER} header` });
        }
    }

    let decoded;

    try {
        decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    } catch (err) {
        console.error('Auth middleware error:', err.message);
        return res.status(401).json({ error: 'Unauthorized' });
    }

    let session;

    try {
        session = await findSession(decoded);
    } catch (err) {
        // Not a 401: a database problem must not sign everyone out.
        console.error('Session check failed:', err.message);
        return res.status(500).json({ error: 'Unable to check your session' });
    }

    if (!session) {
        return res.status(401).json({ error: 'Unauthorized' });
    }

    // req.actor is the person signed in; req.user.id is whose data they use.
    req.actor = { id: decoded.id, email: decoded.email, role: session.role };
    req.user = { ...decoded, id: session.ownerId };

    if (session.role === 'viewer' && !viewerMay(req)) {
        const message = 'Your access is read-only';
        return res.status(403).json({ error: message, message });
    }

    // Everything this request does in the database is limited to this account.
    return runAsTenant(session.ownerId, next);
};

module.exports = authenticate;
