const express = require('express');

const accountService = require('../services/account.service');
const { closeUserSockets } = require('../services/websocket.service');
const { createPasswordCheckLimiter } = require('../middleware/authRateLimit.middleware');
const { passwordError } = require('../utils/accountRules');

const router = express.Router();
// Stops a stolen session from being used to guess the password.
const passwordLimiter = createPasswordCheckLimiter();

// A wrong password is a 400, not a 401: the session itself is still good.
router.post('/password', passwordLimiter, async (req, res) => {
    const { current_password: current, new_password: next } = req.body || {};

    if (typeof current !== 'string' || !current) {
        return res.status(400).json({ error: 'Enter your current password' });
    }

    const invalid = passwordError(next);
    if (invalid) return res.status(400).json({ error: invalid });

    try {
        const token = await accountService.changePassword(req.user.id, current, next);
        if (!token) return res.status(400).json({ error: 'Current password is incorrect' });

        closeUserSockets(req.user.id);
        return res.json({ token });
    } catch (error) {
        console.error('Change password failed:', error.message);
        return res.status(500).json({ error: 'Failed to change password' });
    }
});

router.delete('/', passwordLimiter, async (req, res) => {
    const { password } = req.body || {};

    if (typeof password !== 'string' || !password) {
        return res.status(400).json({ error: 'Enter your password' });
    }

    try {
        const userId = req.user.id;

        if (!(await accountService.deleteAccount(userId, password))) {
            return res.status(400).json({ error: 'Password is incorrect' });
        }

        closeUserSockets(userId);
        // The request log must not point at the account that is now gone.
        req.user = undefined;
        return res.json({ message: 'Account deleted' });
    } catch (error) {
        console.error('Delete account failed:', error.message);
        return res.status(500).json({ error: 'Failed to delete account' });
    }
});

module.exports = router;
