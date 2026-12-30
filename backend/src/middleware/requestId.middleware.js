// Gives every request an ID, returned in X-Request-ID and added to the log
// lines written while handling it. An ID set by the proxy is kept.
const { randomUUID } = require('crypto');
const { requestContext, jsonLogging } = require('../utils/logger');

const VALID_ID = /^[A-Za-z0-9._-]{8,64}$/;
const PROBES = ['/health/live', '/ready'];

function requestId(req, res, next) {
    const incoming = req.get('x-request-id');
    const id = incoming && VALID_ID.test(incoming) ? incoming : randomUUID();

    req.id = id;
    res.setHeader('X-Request-ID', id);

    if (jsonLogging() && !PROBES.includes(req.path)) {
        const startedAt = Date.now();
        // The query string and any ID-like tail may carry tokens.
        const path = req.path.replace(/[A-Za-z0-9_-]{24,}/g, '[id]');

        res.on('finish', () => {
            requestContext.run({ requestId: id }, () => {
                console.log('request', {
                    method: req.method,
                    path,
                    status: res.statusCode,
                    duration_ms: Date.now() - startedAt
                });
            });
        });
    }

    requestContext.run({ requestId: id }, next);
}

module.exports = requestId;
