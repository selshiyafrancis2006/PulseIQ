const crypto = require('crypto');

const db = require('../config/db');
const { sendVerificationEmail } = require('./notification.service');

const CODE_MINUTES = 60;
const MAX_ATTEMPTS = 5;

const hashCode = (channelId, code) =>
    crypto.createHash('sha256').update(`${channelId}:${code}`).digest('hex');

// Mails a new code, which replaces any earlier one. Returns why it could not
// be sent, or null.
async function sendCode(channel, accountEmail) {
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');

    await db.query(
        `UPDATE notification_channels
         SET verification_code_hash = $2, verification_attempts = 0,
             verification_expires_at = NOW() + make_interval(mins => $3)
         WHERE id = $1`,
        [channel.id, hashCode(channel.id, code), CODE_MINUTES]
    );

    try {
        await sendVerificationEmail(channel.email, { code, accountEmail, minutes: CODE_MINUTES });
        return null;
    } catch (error) {
        console.error(`Verification email failed (channel_id: ${channel.id}):`, error.message);
        return 'The verification email could not be sent. Try resending it.';
    }
}

// Returns the verified row, or null for a wrong, expired or used up code.
async function confirmCode(channelId, userId, code) {
    // Counting the attempt first means parallel guesses cannot exceed the limit.
    const attempt = await db.query(
        `UPDATE notification_channels
         SET verification_attempts = verification_attempts + 1
         WHERE id = $1 AND user_id = $2 AND type = 'email'
           AND verification_attempts < $3 AND verification_expires_at > NOW()
         RETURNING verification_code_hash`,
        [channelId, userId, MAX_ATTEMPTS]
    );

    if (attempt.rows[0]?.verification_code_hash !== hashCode(channelId, code)) return null;

    const result = await db.query(
        `UPDATE notification_channels
         SET email_verified_at = NOW(), verification_code_hash = NULL,
             verification_expires_at = NULL, verification_attempts = 0
         WHERE id = $1 AND user_id = $2 AND verification_code_hash = $3
         RETURNING *`,
        [channelId, userId, attempt.rows[0].verification_code_hash]
    );

    return result.rows[0] || null;
}

module.exports = { sendCode, confirmCode };
