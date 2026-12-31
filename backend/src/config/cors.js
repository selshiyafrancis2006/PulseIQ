const isProduction = process.env.NODE_ENV === 'production';

const allowedOrigins = (process.env.CORS_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);

if (allowedOrigins.length === 0 && isProduction) {
    console.warn(
        'CORS_ORIGINS is not set - browsers on other origins will be blocked. ' +
        'Set CORS_ORIGINS to your frontend URL(s), comma-separated.'
    );
}

function isOriginAllowed(origin) {
    if (!origin) return true;

    if (allowedOrigins.length === 0) {
        return !isProduction;
    }

    return allowedOrigins.includes(origin);
}


// The page and its WebSocket share an address behind the bundled nginx, so
// that needs no CORS_ORIGINS entry.
function isSameHost(origin, host) {
    try {
        return Boolean(host) && new URL(origin).host === host.toLowerCase();
    } catch {
        return false;
    }
}
// Origins whose requests may carry the session cookie. Development without
// CORS_ORIGINS trusts pages served from this computer only.
function isTrustedOrigin(origin, host) {
    if (!origin) return false;
    if (allowedOrigins.includes(origin) || isSameHost(origin, host)) return true;
    return !isProduction && allowedOrigins.length === 0 &&
        /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

const corsOptions = {
    origin(origin, callback) {
        return callback(null, isOriginAllowed(origin));
    },
    exposedHeaders: ['X-Export-Truncated']
};

module.exports = {
    ...corsOptions,
    isOriginAllowed,
    isSameHost,
    isTrustedOrigin
};
