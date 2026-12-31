const authService = require('../services/auth.service');
const { setSessionCookie, clearSessionCookie } = require('../utils/sessionCookie');
const { normalizeEmail, isValidEmail, passwordError } = require('../utils/accountRules');

// Open unless the operator sets ALLOW_REGISTRATION=false.
const registrationOpen = () =>
    String(process.env.ALLOW_REGISTRATION || '').trim().toLowerCase() !== 'false';

const getRegistrationStatus = (req, res) => {
    res.json({ open: registrationOpen() });
};

const registerUser = async (req, res) => {

    if (!registrationOpen()) {
        return res.status(403).json({
            error: 'Registration is turned off on this server'
        });
    }

    try {

        const { email, password } = req.body;

        if (!email || !password) {
            return res.status(400).json({
                error: 'Email and password are required'
            });
        }

        if (!isValidEmail(normalizeEmail(email))) {
            return res.status(400).json({
                error: 'Enter a valid email address'
            });
        }

        const invalidPassword = passwordError(password);

        if (invalidPassword) {
            return res.status(400).json({
                error: invalidPassword
            });
        }

        const data = await authService.register(email, password);
        setSessionCookie(req, res, data.token);

        res.json(data);

    } catch (err) {

        console.error('Register error:', err);

        if (err.message === 'EMAIL_EXISTS') {
            return res.status(400).json({
                error: 'Email already registered'
            });
        }

        res.status(500).json({
            error: 'Registration failed'
        });

    }

};

const loginUser = async (req, res) => {

    try {

        const { email, password } = req.body;

        if (typeof email !== 'string' || typeof password !== 'string' || !email || !password) {
            return res.status(400).json({
                error: 'Email and password are required'
            });
        }

        const data = await authService.login(email, password, req.body.code);
        setSessionCookie(req, res, data.token);

        res.json(data);

    } catch (err) {

        console.error('Login error:', err);

        // Not req.user: nobody is signed in. Only the request log reads this.
        if (err.userId) req.logUserId = err.userId;

        // Not a 401: the password was right, so it is not a failed attempt.
        if (err.message === 'TWO_FACTOR_REQUIRED') {
            return res.status(403).json({
                error: 'Enter the code from your authenticator app',
                two_factor_required: true
            });
        }

        if (err.message === 'INVALID_CODE') {
            return res.status(401).json({
                error: 'Invalid two-factor code',
                two_factor_required: true
            });
        }

        if (err.message === 'INVALID_CREDENTIALS') {
            return res.status(401).json({
                error: 'Invalid email or password'
            });
        }

        res.status(500).json({
            error: 'Login failed'
        });

    }

};

const logoutUser = (req, res) => {
    clearSessionCookie(req, res);
    res.status(204).end();
};

module.exports = {
    logoutUser,
    getRegistrationStatus,
    registerUser,
    loginUser
};