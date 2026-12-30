const rateLimit = require('express-rate-limit');
const { ipKeyGenerator } = require('express-rate-limit');

const { sharedStore } = require('./rateLimitStore');

const WINDOW_MS = 60 * 1000;

// `name` keeps this limiter's shared counts apart from the others.
function createLimiter({ name, limit, keyGenerator, message }) {
    return rateLimit({
        ...sharedStore(name),
        windowMs: WINDOW_MS,
        limit,
        standardHeaders: 'draft-8',
        legacyHeaders: false,
        keyGenerator,
        message: { message }
    });
}

const clientIp = (req) => ipKeyGenerator(req.ip || 'unknown');

// Public status pages need no login, so limit them per client IP. A page
// polls two endpoints every 30 seconds, so 120 per minute leaves plenty of
// room for several viewers behind one office address.
const publicStatusLimiter = createLimiter({
    name: 'public-status',
    limit: 120,
    keyGenerator: clientIp,
    message: 'Too many requests. Please retry later.'
});

// Heartbeats are keyed by monitor AND client IP, so someone flooding a
// monitor's URL with bad tokens cannot throttle the real sender (which would
// make the monitor report a false DOWN).
const heartbeatMonitorLimiter = createLimiter({
    name: 'heartbeat-monitor',
    limit: 60,
    keyGenerator: (req) => `hb:${req.params.monitorId}:${clientIp(req)}`,
    message: 'Too many heartbeat requests for this monitor. Please retry later.'
});

// Coarse backstop per IP across all monitors, so guessing monitor IDs and
// tokens cannot be spread over many buckets.
const heartbeatIpLimiter = createLimiter({
    name: 'heartbeat-ip',
    limit: 600,
    keyGenerator: clientIp,
    message: 'Too many heartbeat requests. Please retry later.'
});

// The subscribe form sends email to an address the visitor types in.
const subscribeLimiter = createLimiter({
    name: 'subscribe',
    limit: Number(process.env.STATUS_SUBSCRIBES_PER_MINUTE) || 3,
    keyGenerator: clientIp,
    message: 'Too many subscription requests. Please retry in a minute.'
});

module.exports = {
    subscribeLimiter,
    publicStatusLimiter,
    heartbeatLimiters: [heartbeatIpLimiter, heartbeatMonitorLimiter],
    createLimiter
};