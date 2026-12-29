const bcrypt = require('bcryptjs');

const pool = require('../config/db');
const { signToken } = require('./session.service');

async function findWithPassword(userId, password) {
    const result = await pool.query('SELECT * FROM users WHERE id = $1', [userId]);
    const user = result.rows[0];

    return user && await bcrypt.compare(password, user.password) ? user : null;
}

// Returns a token for the session that made the change, or null when the
// current password is wrong.
async function changePassword(userId, currentPassword, newPassword) {
    const user = await findWithPassword(userId, currentPassword);
    if (!user) return null;

    // The old hash in WHERE stops two simultaneous changes both succeeding.
    const result = await pool.query(
        `UPDATE users SET password = $1, session_version = session_version + 1
         WHERE id = $2 AND password = $3
         RETURNING id, email, session_version, role`,
        [await bcrypt.hash(newPassword, 10), userId, user.password]
    );

    if (!result.rows.length) return null;

    // A reset link asked for earlier must not undo this change.
    await pool.query('DELETE FROM password_reset_tokens WHERE user_id = $1', [userId]);

    return signToken(result.rows[0]);
}

// Every table that belongs to a user is removed by ON DELETE CASCADE.
async function deleteAccount(userId, password) {
    if (!(await findWithPassword(userId, password))) return false;

    await pool.query('DELETE FROM users WHERE id = $1', [userId]);
    return true;
}

const checkPassword = async (userId, password) =>
    Boolean(await findWithPassword(userId, password));

module.exports = { changePassword, checkPassword, deleteAccount };
