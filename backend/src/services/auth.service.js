const bcrypt = require('bcryptjs');


const pool = require('../config/db');

const { signToken } = require('./session.service');
const twoFactor = require('./twoFactor.service');
const { normalizeEmail } = require('../utils/accountRules');

// Same defaults as the ones originally seeded globally in init.sql,
// now created per-user at signup time instead.
const DEFAULT_ALERT_RULES = [
    // Warning at the threshold, Critical at critical_threshold.
    { metric_name: 'cpu_usage', operator: '>', threshold: 80, duration: 3, critical_threshold: 90 },
    { metric_name: 'memory_usage', operator: '>', threshold: 85, duration: 3, critical_threshold: 90 },
    { metric_name: 'disk_usage', operator: '>', threshold: 90, duration: 1, severity: 'critical' },
    // APM rules are evaluated once a minute by jobs/apm.job.js, so duration 3
    // means 3 consecutive minutes over the threshold.
    { metric_name: 'apm_p95_ms', operator: '>', threshold: 1000, duration: 3 },
    { metric_name: 'apm_error_rate', operator: '>', threshold: 5, duration: 3 }
];

const UNKNOWN_USER_HASH = bcrypt.hashSync('no-such-user', 10);

const register = async (email, password) => {
    const address = normalizeEmail(email);

    const existing = await pool.query(
        'SELECT id FROM users WHERE LOWER(BTRIM(email)) = $1',
        [address]
    );

    if (existing.rows.length > 0) {
        throw new Error('EMAIL_EXISTS');
    }

    const hashed = await bcrypt.hash(password, 10);
    const client = await pool.connect();
    let user;

    // An account never exists without its default rules.
    try {
        await client.query('BEGIN');

        const result = await client.query(
            `INSERT INTO users (email, password)
             VALUES ($1, $2)
             RETURNING id, email, session_version`,
            [address, hashed]
        );

        user = result.rows[0];

        for (const rule of DEFAULT_ALERT_RULES) {
            await client.query(
                `INSERT INTO alert_rules (metric_name, operator, threshold, duration, user_id, is_default, severity, critical_threshold)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                [rule.metric_name, rule.operator, rule.threshold, rule.duration, user.id, true, rule.severity ?? 'warning', rule.critical_threshold ?? null]
            );
        }

        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});

        // The same address registered at the same moment.
        if (error.code === '23505' && error.constraint === 'users_email_key') {
            throw new Error('EMAIL_EXISTS');
        }

        throw error;
    } finally {
        client.release();
    }

    return { token: signToken(user), email: user.email };
};

const login = async (email, password, code) => {
    const typed = email.trim();

    const result = await pool.query(
        'SELECT * FROM users WHERE LOWER(BTRIM(email)) = $1 ORDER BY id',
        [normalizeEmail(email)]
    );

    // Old accounts that differ only by case need their exact spelling.
    const user =
        result.rows.find((row) => row.email === email) ||
        result.rows.find((row) => row.email === typed) ||
        (result.rows.length === 1 ? result.rows[0] : null);

    if (!user) {
        // Takes as long as a wrong password, so timing does not show which emails exist.
        await bcrypt.compare(password, UNKNOWN_USER_HASH);
        throw new Error('INVALID_CREDENTIALS');
    }

    const valid = await bcrypt.compare(password, user.password);

    if (!valid) {
        const error = new Error('INVALID_CREDENTIALS');

        // Lets the request log attach the failure to this account.
        error.userId = user.id;
        throw error;
    }

    if (user.totp_enabled_at) {
        if (!code) throw new Error('TWO_FACTOR_REQUIRED');

        if (!(await twoFactor.useCode(user.id, code))) {
            const error = new Error('INVALID_CODE');
            error.userId = user.id;
            throw error;
        }
    }

    return {
        token: signToken({ ...user, role: user.account_owner_id ? user.role : undefined }),
        email: user.email
    };
};

module.exports = {
    register,
    login
};
