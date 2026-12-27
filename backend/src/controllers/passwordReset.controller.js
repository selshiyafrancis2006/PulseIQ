const service = require('../services/passwordReset.service');
const { normalizeEmail, isValidEmail, passwordError } = require('../utils/accountRules');

const forgotPassword = (req, res) => {
    const email = normalizeEmail(req.body?.email);

    if (!isValidEmail(email)) {
        return res.status(400).json({ error: 'Enter a valid email address' });
    }

    if (!service.resetAvailable()) {
        return res.status(503).json({
            error: 'Email is not set up on this server. Ask its administrator for a reset link.'
        });
    }

    // Answer first: neither the reply nor its timing shows whether the
    // account exists.
    res.json({ message: 'If that address has an account, a reset link is on its way.' });

    service.sendResetEmails(email).catch((error) => {
        console.error('Password reset email failed:', error.message);
    });
};

const resetPassword = async (req, res) => {
    const { token, password } = req.body || {};

    if (typeof token !== 'string' || !token) {
        return res.status(400).json({ error: 'This reset link is invalid or has expired' });
    }

    const invalid = passwordError(password);
    if (invalid) return res.status(400).json({ error: invalid });

    try {
        if (!(await service.resetPassword(token, password))) {
            return res.status(400).json({ error: 'This reset link is invalid or has expired' });
        }

        return res.json({ message: 'Password changed. You can sign in now.' });
    } catch (error) {
        console.error('Password reset failed:', error.message);
        return res.status(500).json({ error: 'Password reset failed' });
    }
};

module.exports = { forgotPassword, resetPassword };
