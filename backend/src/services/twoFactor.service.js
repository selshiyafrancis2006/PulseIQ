const crypto = require('crypto');

const pool = require('../config/db');
const { generateSecret, matchingStep } = require('../utils/totp');
const { encryptUrl: encrypt, decryptUrl: decrypt } = require('./notificationChannelCrypto.service');
const { signToken } = require('./session.service');

const RECOVERY_CODES = 8;

const hashCode = (code) => crypto.createHash('sha256').update(code).digest('hex');
const cleanCode = (code) => (typeof code === 'string' ? code.replace(/[\s-]/g, '').toLowerCase() : '');

async function loadUser(userId) {
    const { rows } = await pool.query(
        `SELECT totp_secret, totp_enabled_at, totp_recovery_hashes
         FROM users WHERE id = $1`,
        [userId]
    );
    return rows[0] || null;
}

async function status(userId) {
    const user = await loadUser(userId);
    return {
        enabled: Boolean(user?.totp_enabled_at),
        recovery_codes_left: user?.totp_recovery_hashes?.length ?? 0
    };
}

// Stores a new secret that takes effect only once a code from it is confirmed.
async function setup(userId, email) {
    const secret = generateSecret();
    const { rowCount } = await pool.query(
        `UPDATE users SET totp_secret = $2, totp_last_step = NULL
         WHERE id = $1 AND totp_enabled_at IS NULL`,
        [userId, encrypt(secret)]
    );

    if (!rowCount) return null;

    const label = encodeURIComponent(`PulseIQ:${email}`);
    return { secret, otpauth_url: `otpauth://totp/${label}?secret=${secret}&issuer=PulseIQ` };
}

// Turns it on. Other sessions are signed out; the returned token replaces the
// caller's own.
async function enable(userId, code) {
    const user = await loadUser(userId);
    if (!user?.totp_secret || user.totp_enabled_at) return null;

    const step = matchingStep(decrypt(user.totp_secret), cleanCode(code));
    if (step === null) return null;

    const codes = Array.from({ length: RECOVERY_CODES }, () => crypto.randomBytes(5).toString('hex'));
    const { rows } = await pool.query(
        `UPDATE users
         SET totp_enabled_at = NOW(), totp_last_step = $2, totp_recovery_hashes = $3,
             session_version = session_version + 1
         WHERE id = $1 AND totp_enabled_at IS NULL
         RETURNING id, email, session_version, role, account_owner_id`,
        [userId, step, codes.map(hashCode)]
    );

    if (!rows.length) return null;

    const [row] = rows;
    return {
        recovery_codes: codes,
        token: signToken({ ...row, role: row.account_owner_id ? row.role : undefined })
    };
}

// True when the code is a current one-time code not used before, or an unused
// recovery code. Either way it cannot be used again.
async function useCode(userId, input) {
    const code = cleanCode(input);
    const user = await loadUser(userId);
    if (!user?.totp_enabled_at || !code) return false;

    if (/^\d{6}$/.test(code)) {
        const step = matchingStep(decrypt(user.totp_secret), code);
        if (step === null) return false;

        const { rowCount } = await pool.query(
            `UPDATE users SET totp_last_step = $2
             WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2)`,
            [userId, step]
        );
        return rowCount === 1;
    }

    const { rowCount } = await pool.query(
        `UPDATE users SET totp_recovery_hashes = array_remove(totp_recovery_hashes, $2)
         WHERE id = $1 AND $2 = ANY(totp_recovery_hashes)`,
        [userId, hashCode(code)]
    );
    return rowCount === 1;
}

async function disable(userId) {
    await pool.query(
        `UPDATE users
         SET totp_secret = NULL, totp_enabled_at = NULL, totp_last_step = NULL,
             totp_recovery_hashes = NULL
         WHERE id = $1`,
        [userId]
    );
}

module.exports = { status, setup, enable, useCode, disable };
