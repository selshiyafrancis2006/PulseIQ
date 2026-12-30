// A short in-memory cache for the public endpoints, so heavy traffic does not
// reach the database on every view. Each backend process has its own copy:
// owner changes clear it here and tell the other instances to do the same.
const eventBus = require('./eventBus.service');

const DEFAULT_SECONDS = 15;
const MAX_ENTRIES = 500;

const entries = new Map();

function ttlMs() {
    const value = process.env.STATUS_PAGE_CACHE_SECONDS;
    // Off by default under test, where the database is changed directly.
    const fallback = process.env.NODE_ENV === 'test' ? 0 : DEFAULT_SECONDS;
    const seconds = value === undefined || value === '' ? fallback : Number(value);
    return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 300) * 1000 : 0;
}

// The promise itself is cached, so simultaneous misses share one load.
function cached(key, load) {
    const ttl = ttlMs();
    if (!ttl) return load();

    const hit = entries.get(key);
    if (hit && hit.expires > Date.now()) return hit.value;

    if (entries.size >= MAX_ENTRIES) entries.delete(entries.keys().next().value);

    const value = load();
    entries.set(key, { value, expires: Date.now() + ttl });
    value.catch(() => entries.delete(key));
    return value;
}

const clearStatusPageCache = () => {
    entries.clear();
    eventBus.publish('status-cache');
};

eventBus.subscribe('status-cache', () => entries.clear());

// Clears before the reply to a change goes out, so the owner sees it at once.
function clearCacheOnChange(req, res, next) {
    if (req.method !== 'GET') {
        const json = res.json.bind(res);
        res.json = (body) => {
            clearStatusPageCache();
            return json(body);
        };
    }
    next();
}

module.exports = { cached, clearStatusPageCache, clearCacheOnChange };
