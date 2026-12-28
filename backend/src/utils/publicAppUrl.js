// Where the frontend lives, for links in emails and feeds.
// Never derive this URL from an incoming request or Host header.
function publicAppUrl() {
    const configured = process.env.APP_URL ||
        (process.env.CORS_ORIGINS || '').split(',')[0];

    if (!configured || typeof configured !== 'string') {
        return process.env.NODE_ENV === 'production'
            ? null
            : 'http://localhost:5173';
    }

    let url;

    try {
        url = new URL(configured.trim());
    } catch {
        return null;
    }

    if (
        !['http:', 'https:'].includes(url.protocol) ||
        !url.hostname ||
        url.username ||
        url.password
    ) {
        return null;
    }

    if (process.env.NODE_ENV === 'production') {
        const hostname = url.hostname.toLowerCase();

        if (
            url.protocol !== 'https:' ||
            hostname === 'localhost' ||
            hostname.endsWith('.localhost') ||
            hostname === '127.0.0.1' ||
            hostname === '::1'
        ) {
            return null;
        }
    }

    return url.toString().replace(/\/+$/, '');
}

module.exports = { publicAppUrl };
