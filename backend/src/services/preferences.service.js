const db = require('../config/db');
const { retentionDays } = require('./logRetention.service');

const MAX_DAYS = 3650;

function isTimeZone(value) {
    if (typeof value !== 'string' || !value || value.length > 64) return false;

    try {
        new Intl.DateTimeFormat('en', { timeZone: value });
        return true;
    } catch {
        return false;
    }
}

// The server's LOG_RETENTION_DAYS caps every user. 0 means it keeps logs forever.
async function getPreferences(userId) {
    const { rows } = await db.query(
        'SELECT timezone, log_retention_days FROM users WHERE id = $1',
        [userId]
    );

    return {
        timezone: rows[0]?.timezone ?? null,
        log_retention_days: rows[0]?.log_retention_days ?? null,
        server_log_retention_days: retentionDays()
    };
}

// Only the fields that are present change; null restores the default.
// Returns { error } or { changed }.
async function updatePreferences(userId, body = {}) {
    const keys = Object.keys(body);
    const allowed = ['timezone', 'log_retention_days'];

    if (!keys.length || keys.some((key) => !allowed.includes(key))) {
        return { error: `Provide supported fields: ${allowed.join(', ')}` };
    }

    const { timezone, log_retention_days: days } = body;

    if (timezone !== undefined && timezone !== null && !isTimeZone(timezone)) {
        return { error: 'timezone is not a known time zone' };
    }

    if (days !== undefined && days !== null) {
        const server = retentionDays();
        const max = server > 0 ? Math.min(server, MAX_DAYS) : MAX_DAYS;

        if (!Number.isInteger(days) || days < 1 || days > max) {
            return { error: `log_retention_days must be a whole number from 1 to ${max}` };
        }
    }

    // Column names come from the fixed list above.
    await db.query(
        `UPDATE users SET ${keys.map((key, i) => `${key} = $${i + 2}`).join(', ')}
         WHERE id = $1`,
        [userId, ...keys.map((key) => body[key])]
    );

    return { changed: keys };
}

module.exports = { getPreferences, updatePreferences, isTimeZone };
