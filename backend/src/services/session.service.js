const jwt = require('jsonwebtoken');

const pool = require('../config/db');
const JWT_SECRET = require('../config/jwt');

const signToken = (user) =>
    jwt.sign(
        {
            id: user.id,
            email: user.email,
            sv: user.session_version ?? 0,
            // Only team members have a role. The browser reads it for display;
            // the server always takes the role from the database.
            ...(user.role && { role: user.role })
        },
        JWT_SECRET,
        { algorithm: 'HS256', expiresIn: '7d' }
    );

// Null once the account is deleted or its password has changed since the token
// was signed. Tokens from before session versions count as version 0.
// ownerId is the account whose data the person works on.
async function findSession(decoded) {
    if (!Number.isSafeInteger(decoded?.id) || decoded.id < 1 || decoded.id > 2147483647) return null;

    const { rows } = await pool.query(
        'SELECT session_version, account_owner_id, role FROM users WHERE id = $1',
        [decoded.id]
    );

    if (!rows.length || rows[0].session_version !== (decoded.sv ?? 0)) return null;

    return {
        ownerId: rows[0].account_owner_id ?? decoded.id,
        role: rows[0].account_owner_id ? rows[0].role : 'owner'
    };
}

module.exports = { signToken, findSession };
