const rateLimit = require('express-rate-limit');

const configured = Number(process.env.CHANNEL_TESTS_PER_10_MINUTES);

// A test sends a real message to an address the user typed in, so it is
// limited per signed-in user across all of their channels. Deleting and
// recreating a channel does not reset it.
function createChannelTestLimiter(
    limit = Number.isInteger(configured) && configured > 0 ? configured : 10
) {
    return rateLimit({
        windowMs: 10 * 60 * 1000,
        limit,
        standardHeaders: 'draft-8',
        legacyHeaders: false,
        keyGenerator: (req) => `channel-test:${req.user?.id ?? 'anonymous'}`,
        validate: { keyGeneratorIpFallback: false },
        message: { ok: false, message: 'Too many test notifications. Please wait a few minutes.' }
    });
}

module.exports = {
    createChannelTestLimiter,
    channelTestLimiter: createChannelTestLimiter()
};
