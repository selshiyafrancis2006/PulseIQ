// Where the frontend lives, for links in emails and feeds. It is never taken
// from the request, so a forged Host header cannot put a link in an email.
function publicAppUrl() {
    const configured = process.env.APP_URL ||
        (process.env.CORS_ORIGINS || '').split(',')[0];
    const url = configured.trim().replace(/\/+$/, '');

    if (/^https?:\/\//i.test(url)) return url;
    return process.env.NODE_ENV === 'production' ? null : 'http://localhost:5173';
}

module.exports = { publicAppUrl };
