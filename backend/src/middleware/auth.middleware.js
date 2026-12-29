const jwt = require('jsonwebtoken');

const JWT_SECRET = require('../config/jwt');
const { isSessionCurrent } = require('../services/session.service');

const authenticate = async (req, res, next) => {
    const authHeader = req.headers.authorization;

    if (!authHeader) {
        return res.status(401).json({ error: 'Access denied' });
    }

    const match = authHeader.match(/^Bearer\s+(\S+)$/i);

    if (!match) {
        return res.status(401).json({ error: 'Invalid token' });
    }

    const token = match[1];

    let decoded;

    try {
        decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    } catch (err) {
        console.error('Auth middleware error:', err.message);
        return res.status(401).json({ error: 'Unauthorized' });
    }

    try {
        if (!(await isSessionCurrent(decoded))) {
            return res.status(401).json({ error: 'Unauthorized' });
        }
    } catch (err) {
        // Not a 401: a database problem must not sign everyone out.
        console.error('Session check failed:', err.message);
        return res.status(500).json({ error: 'Unable to check your session' });
    }

    req.user = decoded;
    return next();
};

module.exports = authenticate;
