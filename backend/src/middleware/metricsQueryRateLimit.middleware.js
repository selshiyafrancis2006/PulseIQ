const { createLimiter } = require('./publicRateLimit.middleware');

const metricsQueryLimiter = createLimiter({
    name: 'metrics-query',
    limit: 60,
    keyGenerator: (req) => `metrics-query:${req.user.id}`,
    message: 'Too many metrics queries. Please retry later.'
});

module.exports = metricsQueryLimiter;
