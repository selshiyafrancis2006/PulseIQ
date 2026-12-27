const REDACTED = '[REDACTED]';
const SECRET_NAME = /token|secret|passw|pwd|api[_-]?key|auth|signature|credential|session|cookie|jwt|^(key|sig|code)$/i;
const MAX_URL = 200;
const SLOW_MS = 1000;

// Read endpoints the frontend calls on a timer.
const POLLED_PATHS = [
    '/api/alerts',
    '/api/alert-rules',
    '/api/anomalies',
    '/api/apm',
    '/api/hosts',
    '/api/maintenance-windows',
    '/api/metrics',
    '/api/monitors',
    '/api/public/status',
    '/api/service-health',
    '/metrics'
];

function decodeName(name) {
    try {
        return decodeURIComponent(name.replace(/\+/g, ' '));
    } catch {
        return name;
    }
}

// Replaces the values of secret-looking query parameters.
function redactUrl(url) {
    const start = url.indexOf('?');

    if (start === -1) return url;

    const query = url
        .slice(start + 1)
        .split('&')
        .map((pair) => {
            const equals = pair.indexOf('=');

            if (equals === -1) return pair;

            const name = pair.slice(0, equals);

            return SECRET_NAME.test(decodeName(name)) ? `${name}=${REDACTED}` : pair;
        })
        .join('&');

    return `${url.slice(0, start)}?${query}`;
}

function truncate(value, max) {
    if (typeof value !== 'string' || value.length <= max) return value;

    return `${value.slice(0, max - 3)}...`;
}

const cleanUrl = (url) => truncate(redactUrl(url), MAX_URL);

// Successful, fast, automatic requests. Errors, slow requests and anything
// that changes data are always logged.
function isRoutineRequest({ method, url, status, durationMs }) {
    if (status >= 400 || durationMs >= SLOW_MS) return false;

    if (method === 'OPTIONS') return true;

    const path = url.split('?')[0].replace(/(.)\/+$/, '$1').toLowerCase();

    if (method === 'POST') return path.startsWith('/api/heartbeat/');

    if (method !== 'GET' && method !== 'HEAD') return false;

    return path === '/' || POLLED_PATHS.some(
        (prefix) => path === prefix || path.startsWith(`${prefix}/`)
    );
}

module.exports = {
    cleanUrl,
    redactUrl,
    truncate,
    isRoutineRequest
};
