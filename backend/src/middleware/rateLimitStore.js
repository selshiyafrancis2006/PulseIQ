// Keeps rate limit counts in PostgreSQL, so a limit covers all backend
// instances together instead of being multiplied by their number.
const crypto = require('crypto');
const db = require('../config/db');
const { sharedStateEnabled } = require('../config/sharedState');

class PostgresRateLimitStore {
    constructor(name) {
        this.prefix = `${name}:`;
        this.localKeys = false;
        this.windowMs = 60 * 1000;
    }

    init(options) {
        this.windowMs = options.windowMs;
    }

    // Keys hold addresses and emails, so only a digest is stored.
    digest(key) {
        return this.prefix + crypto.createHash('sha256').update(key).digest('hex');
    }

    async increment(key) {
        const { rows } = await db.query(
            `INSERT INTO rate_limit_hits AS r (key, hits, reset_at)
             VALUES ($1, 1, NOW() + $2 * INTERVAL '1 millisecond')
             ON CONFLICT (key) DO UPDATE SET
                 hits = CASE WHEN r.reset_at <= NOW() THEN 1 ELSE r.hits + 1 END,
                 reset_at = CASE WHEN r.reset_at <= NOW()
                     THEN EXCLUDED.reset_at ELSE r.reset_at END
             RETURNING hits, reset_at`,
            [this.digest(key), this.windowMs]
        );

        return { totalHits: rows[0].hits, resetTime: rows[0].reset_at };
    }

    async decrement(key) {
        await db.query(
            'UPDATE rate_limit_hits SET hits = GREATEST(hits - 1, 0) WHERE key = $1',
            [this.digest(key)]
        );
    }

    async resetKey(key) {
        await db.query('DELETE FROM rate_limit_hits WHERE key = $1', [this.digest(key)]);
    }
}

// Spread into rateLimit() options. Each limiter needs its own name.
// If the store fails, the request is let through: the routes behind these
// limits need the database themselves.
function sharedStore(name) {
    return sharedStateEnabled()
        ? { store: new PostgresRateLimitStore(name), passOnStoreError: true }
        : {};
}

async function cleanupRateLimits() {
    const result = await db.query('DELETE FROM rate_limit_hits WHERE reset_at < NOW()');

    return result.rowCount;
}

module.exports = { PostgresRateLimitStore, sharedStore, cleanupRateLimits };
