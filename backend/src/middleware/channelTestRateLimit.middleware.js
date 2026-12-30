const rateLimit = require('express-rate-limit');
const { sharedStore } = require('./rateLimitStore');

const configured = Number(process.env.CHANNEL_TESTS_PER_10_MINUTES);

// Tests and verification codes send real messages to addresses the user typed
// in, so they share one limit per signed-in user. Deleting and recreating a
// channel does not reset it.
function createChannelTestLimiter(
    limit = Number.isInteger(configured) && configured > 0 ? configured : 10,
    options = {}
) {
    return rateLimit({
        ...sharedStore('channel-test'),
        ...options,
        windowMs: 10 * 60 * 1000,
        limit,
        standardHeaders: 'draft-8',
        legacyHeaders: false,
        keyGenerator: (req) => `channel-test:${req.user?.id ?? 'anonymous'}`,
        validate: { keyGeneratorIpFallback: false },
        message: { ok: false, message: 'Too many test or verification messages. Please wait a few minutes.' }
    });
}

const channelTestLimiter = createChannelTestLimiter();

module.exports = {
    createChannelTestLimiter,
    channelTestLimiter,
    // For requests that only sometimes send mail. Shares the same count.
    limitWhen: (sends) => (req, res, next) =>
        sends(req) ? channelTestLimiter(req, res, next) : next()
};
