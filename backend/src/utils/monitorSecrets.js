// Monitor request headers and bodies can hold credentials. Responses never carry
// a sensitive header value; viewers see no header values or body at all.
const SENSITIVE_HEADER_PATTERN =
    /^(authorization|proxy-authorization|cookie|x-api-key)$|api[-_]?key|token|secret|password|passwd|credential|session|auth/i;

const MASK = '********';

function presentMonitor(monitor, role) {
    const viewer = role === 'viewer';
    const headers = Object.fromEntries(
        Object.entries(monitor.headers || {}).map(([name, value]) => [
            name,
            viewer || SENSITIVE_HEADER_PATTERN.test(name) ? MASK : value
        ])
    );

    return { ...monitor, headers, ...(viewer && { body: null }) };
}

const originOf = (url) => {
    try {
        return new URL(url).origin;
    } catch {
        return null;
    }
};

// Puts stored values back where the client sent the mask. A stored credential is
// never carried to another origin: whoever changes the URL must type it again.
// Returns { headers } or { error }.
function restoreHeaders(submitted, stored, oldUrl, newUrl) {
    const known = new Map(
        Object.entries(stored || {}).map(([name, value]) => [name.toLowerCase(), value])
    );
    const moved = originOf(oldUrl) !== originOf(newUrl);
    const headers = {};

    for (const [name, value] of Object.entries(submitted || {})) {
        const saved = known.get(name.toLowerCase());
        const kept = value === MASK || (value === saved && SENSITIVE_HEADER_PATTERN.test(name));

        if (value === MASK && saved === undefined) {
            return { error: `Enter a value for the ${name} header` };
        }
        if (kept && moved) {
            return { error: `Enter the ${name} header again, because the URL now points somewhere else` };
        }
        headers[name] = value === MASK ? saved : value;
    }

    return { headers };
}

module.exports = { MASK, SENSITIVE_HEADER_PATTERN, presentMonitor, restoreHeaders };
