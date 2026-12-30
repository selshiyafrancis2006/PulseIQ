const rateLimit = require('express-rate-limit');
const { ipKeyGenerator } = require('express-rate-limit');

const { sharedStore } = require('./rateLimitStore');

const MINUTE = 60 * 1000;

function fromEnv(name, fallback) {
    const value = Number(process.env[name]);

    return Number.isInteger(value) && value > 0 ? value : fallback;
}

const clientIp = (req) => ipKeyGenerator(req.ip || 'unknown');

function limiter({ identifier, windowMs, limit, keyGenerator, error, ...options }) {
    return rateLimit({
        ...sharedStore(identifier),
        identifier,
        windowMs,
        limit,
        keyGenerator,
        standardHeaders: 'draft-8',
        legacyHeaders: false,
        // The login page shows `error`.
        message: { error },
        ...options
    });
}

// Only wrong credentials count, so signing in normally never uses up a limit.
const failuresOnly = {
    skipSuccessfulRequests: true,
    requestWasSuccessful: (req, res) => res.statusCode !== 401
};

// Two limits: a tight one per address and email, so that someone else's
// guessing does not lock the owner out from another address, and a wider one
// per address against trying many emails.
function createLoginLimiters({
    perAccount = fromEnv('LOGIN_ATTEMPTS_PER_ACCOUNT', 10),
    perIp = fromEnv('LOGIN_ATTEMPTS_PER_IP', 50)
} = {}) {
    const shared = {
        windowMs: 15 * MINUTE,
        error: 'Too many failed sign-in attempts. Please wait 15 minutes and try again.',
        ...failuresOnly
    };

    return [
        limiter({ ...shared, identifier: 'login-ip', limit: perIp, keyGenerator: clientIp }),
        limiter({
            ...shared,
            identifier: 'login-account',
            limit: perAccount,
            keyGenerator: (req) => {
                const email = typeof req.body?.email === 'string'
                    ? req.body.email.trim().toLowerCase().slice(0, 254)
                    : '';

                return `${clientIp(req)}:${email}`;
            }
        })
    ];
}

function createRegisterLimiter({ limit = fromEnv('REGISTRATIONS_PER_HOUR', 10) } = {}) {
    return limiter({
        identifier: 'register',
        windowMs: 60 * MINUTE,
        limit,
        keyGenerator: clientIp,
        error: 'Too many registration attempts. Please try again later.'
    });
}

// Stops reset requests being used to flood an inbox or guess tokens.
function createPasswordResetLimiter({ limit = fromEnv('PASSWORD_RESETS_PER_HOUR', 5) } = {}) {
    return limiter({
        identifier: 'password-reset',
        windowMs: 60 * MINUTE,
        limit,
        keyGenerator: clientIp,
        error: 'Too many password reset attempts. Please try again later.'
    });
}

// Password checks by someone already signed in. Successful ones do not count.
function createPasswordCheckLimiter({ limit = 10 } = {}) {
    return limiter({
        identifier: 'password-check',
        windowMs: 15 * MINUTE,
        limit,
        skipSuccessfulRequests: true,
        keyGenerator: (req) => `password:${req.user?.id ?? 'anonymous'}`,
        validate: { keyGeneratorIpFallback: false },
        error: 'Too many attempts. Please wait 15 minutes and try again.'
    });
}

module.exports = {
    createPasswordCheckLimiter,
    createLoginLimiters,
    createRegisterLimiter,
    createPasswordResetLimiter,
    passwordResetLimiter: createPasswordResetLimiter(),
    loginLimiters: createLoginLimiters(),
    registerLimiter: createRegisterLimiter()
};
