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
const corsOptions = {
    origin(origin, callback) {
        return callback(null, isOriginAllowed(origin));
    },
    exposedHeaders: ['X-Export-Truncated']
};

module.exports = {
    ...corsOptions,
    isOriginAllowed,
    isSameHost
};
