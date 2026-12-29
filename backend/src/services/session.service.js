const jwt = require('jsonwebtoken');

const pool = require('../config/db');
const JWT_SECRET = require('../config/jwt');

const signToken = (user) =>
    jwt.sign(
        { id: user.id, email: user.email, sv: user.session_version ?? 0 },
        JWT_SECRET,
        { algorithm: 'HS256', expiresIn: '7d' }
    );

// False once the account is deleted or its password has changed since the
// token was signed. Tokens from before session versions count as version 0.
async function isSessionCurrent(decoded) {
    if (!Number.isInteger(decoded?.id)) return false;

    const result = await pool.query(
        'SELECT session_version FROM users WHERE id = $1',
        [decoded.id]
    );

    return result.rows.length > 0 && result.rows[0].session_version === (decoded.sv ?? 0);
}

module.exports = { signToken, isSessionCurrent };
