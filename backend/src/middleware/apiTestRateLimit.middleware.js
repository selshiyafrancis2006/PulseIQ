const rateLimit = require('express-rate-limit');
const { sharedStore } = require('./rateLimitStore');

const DEFAULT_RUNS_PER_MINUTE = 10;

function configuredLimit() {
    const value = Number(process.env.API_TEST_RUN_LIMIT_PER_MINUTE);
    return Number.isInteger(value) && value > 0 ? value : DEFAULT_RUNS_PER_MINUTE;
}

// Manual runs make outbound requests, so they are limited per signed-in
// user, not per IP. The route runs after authentication.
function createApiTestRunLimiter(limit = configuredLimit()) {
    return rateLimit({
        ...sharedStore('api-test-run'),
        windowMs: 60 * 1000,
        limit,
        standardHeaders: 'draft-8',
        legacyHeaders: false,
        keyGenerator: (req) => `api-test-run:${req.user?.id ?? 'anonymous'}`,
        validate: { keyGeneratorIpFallback: false },
        message: { error: 'Too many test runs. Please wait a minute and try again.' }
    });
}

module.exports = {
    createApiTestRunLimiter,
    apiTestRunLimiter: createApiTestRunLimiter()
};
