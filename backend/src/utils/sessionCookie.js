// The browser session: the login token in a cookie that page scripts cannot read.
const COOKIE = 'pulseiq_session';
// Sent by the web app with every request. Another site cannot add a custom
// header without a CORS preflight, which only trusted origins pass.
const CSRF_HEADER = 'x-pulseiq-session';
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// nginx talks plain HTTP to the backend even behind an HTTPS proxy, so APP_URL
// counts as well.
const options = (req) => ({
    httpOnly: true,
    sameSite: 'strict',
    secure: req.secure || String(process.env.APP_URL || '').startsWith('https://'),
    path: '/'
});

const setSessionCookie = (req, res, token) =>
    res.cookie(COOKIE, token, { ...options(req), maxAge: MAX_AGE_MS });

const clearSessionCookie = (req, res) => res.clearCookie(COOKIE, options(req));

function readSessionCookie(req) {
    for (const part of String(req.headers.cookie || '').split(';')) {
        const at = part.indexOf('=');
        if (at !== -1 && part.slice(0, at).trim() === COOKIE) return part.slice(at + 1).trim() || null;
    }

    return null;
}

module.exports = { CSRF_HEADER, setSessionCookie, clearSessionCookie, readSessionCookie };
