const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const pool = require('../config/db');
const { normalizeEmail } = require('../utils/accountRules');
const { publicAppUrl } = require('../utils/publicAppUrl');
const { closeUserSockets } = require('./websocket.service');
const { isEmailConfigured, createSmtpTransporter } = require('./notification.service');

const LIFETIME_MINUTES = 60;

const hashToken = (token) =>
    crypto.createHash('sha256').update(token).digest('hex');

const resetAvailable = () => Boolean(publicAppUrl()) && isEmailConfigured();

// Replaces any earlier link. The token is in the URL fragment, which browsers
// do not send to servers, so it stays out of access logs.
async function createResetLink(userId) {
    const token = crypto.randomBytes(32).toString('hex');

    await pool.query('DELETE FROM password_reset_tokens WHERE user_id = $1', [userId]);
    await pool.query(
        `INSERT INTO password_reset_tokens (token_hash, user_id, expires_at)
         VALUES ($1, $2, NOW() + make_interval(mins => $3))`,
        [hashToken(token), userId, LIFETIME_MINUTES]
    );

    return `${publicAppUrl()}/reset-password#token=${token}`;
}

async function findUsers(email) {
    const result = await pool.query(
        'SELECT id, email FROM users WHERE LOWER(BTRIM(email)) = $1 ORDER BY id',
        [normalizeEmail(email)]
    );
    return result.rows;
}

async function sendResetEmails(email) {
    const users = await findUsers(email);
    if (!users.length) return;

    const transporter = createSmtpTransporter();

    for (const user of users) {
        const link = await createResetLink(user.id);

        await transporter.sendMail({
            from: process.env.SMTP_FROM,
            to: user.email,
            subject: 'Reset your PulseIQ password',
            text: `Open this link to choose a new password:\n\n${link}\n\n` +
                `It works once and expires in ${LIFETIME_MINUTES} minutes. ` +
                'If you did not ask for it, you can ignore this email.'
        });
    }
}

// False when the link is unknown, used or expired. Signs out every session.
async function resetPassword(token, newPassword) {
    const hashed = await bcrypt.hash(newPassword, 10);
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        // Deleting first means two requests cannot both use one link.
        const used = await client.query(
            `DELETE FROM password_reset_tokens
             WHERE token_hash = $1 AND expires_at > NOW()
             RETURNING user_id`,
            [hashToken(token)]
        );

        if (used.rows.length) {
            await client.query(
                `UPDATE users SET password = $1, session_version = session_version + 1
                 WHERE id = $2`,
                [hashed, used.rows[0].user_id]
            );
        }

        await client.query('COMMIT');

        // Sockets are only checked when they open, so drop the ones already open.
        if (used.rows.length) closeUserSockets(used.rows[0].user_id);

        return used.rows.length > 0;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

module.exports = { resetAvailable, createResetLink, findUsers, sendResetEmails, resetPassword };
