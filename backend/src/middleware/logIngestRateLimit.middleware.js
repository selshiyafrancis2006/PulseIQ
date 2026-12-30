const rateLimit = require('express-rate-limit');
const { ipKeyGenerator } = require('express-rate-limit');
const { hashApiKey } = require('../utils/apiKey');
const { sharedStore } = require('./rateLimitStore');

const configured = Number(process.env.LOG_INGEST_REQUESTS_PER_MINUTE);

// Log batches per host key, on top of the general agent limit, so a noisy
// application cannot use up the budget for its host's metrics.
module.exports = rateLimit({
    ...sharedStore('log-ingest'),
    windowMs: 60 * 1000,
    limit: Number.isInteger(configured) && configured > 0 ? configured : 60,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    identifier: 'log-ingest',
    keyGenerator: (req) => {
        const apiKey = req.headers['x-api-key'];

        return typeof apiKey === 'string' && apiKey.length > 0 && apiKey.length <= 128
            ? `key:${hashApiKey(apiKey)}`
            : `ip:${ipKeyGenerator(req.ip || 'unknown')}`;
    },
    message: { error: 'Too many log batches. Please retry later.' }
});
