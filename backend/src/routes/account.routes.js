const express = require('express');

const accountService = require('../services/account.service');
const { closeUserSockets } = require('../services/websocket.service');
const { createPasswordCheckLimiter } = require('../middleware/authRateLimit.middleware');
const { passwordError, normalizeEmail, isValidEmail } = require('../utils/accountRules');
const twoFactor = require('../services/twoFactor.service');
const { setSessionCookie, clearSessionCookie } = require('../utils/sessionCookie');
const teamService = require('../services/team.service');
const { idParam } = require('../middleware/inputGuard.middleware');
const { getPreferences, updatePreferences } = require('../services/preferences.service');
const { recordChange, listChanges } = require('../services/configHistory.service');

const router = express.Router();
// Stops a stolen session from being used to guess the password.
const passwordLimiter = createPasswordCheckLimiter();
router.param('id', idParam());

// The published login of a public demo: visitors must not lock each other out.
const isDemoViewer = (actor) => {
    const demo = normalizeEmail(process.env.DEMO_VIEWER_EMAIL);
    return Boolean(demo) && normalizeEmail(actor.email) === demo;
};

const ownerOnly = (req, res, next) => (
    req.actor.role === 'owner'
        ? next()
        : res.status(403).json({ error: 'Only the account owner can manage the team' })
);

router.get('/me', async (req, res) => {
    res.json({ email: req.actor.email, role: req.actor.role });
});

router.get('/team', ownerOnly, async (req, res) => {
    try {
        return res.json(await teamService.listMembers(req.user.id));
    } catch (error) {
        console.error('List team failed:', error.message);
        return res.status(500).json({ error: 'Failed to load the team' });
    }
});

// The owner's password is asked for, so a borrowed session cannot add a login
// that outlives it.
router.post('/team', ownerOnly, passwordLimiter, async (req, res) => {
    const { email, password, role, current_password: current } = req.body || {};
    const address = normalizeEmail(email);

    if (!isValidEmail(address)) {
        return res.status(400).json({ error: 'Enter a valid email address' });
    }
    if (!teamService.ROLES.includes(role)) {
        return res.status(400).json({ error: `role must be one of: ${teamService.ROLES.join(', ')}` });
    }

    const invalid = passwordError(password);
    if (invalid) return res.status(400).json({ error: invalid });

    if (typeof current !== 'string' || !current) {
        return res.status(400).json({ error: 'Enter your current password' });
    }

    try {
        if (!(await accountService.checkPassword(req.actor.id, current))) {
            return res.status(400).json({ error: 'Current password is incorrect' });
        }

        const result = await teamService.addMember(req.user.id, address, password, role);
        if (result.error) return res.status(result.status).json({ error: result.error });

        await recordChange(req.user.id, 'Team member added', `${role} member`);
        return res.status(201).json(result.member);
    } catch (error) {
        console.error('Add team member failed:', error.message);
        return res.status(500).json({ error: 'Failed to add the team member' });
    }
});

router.delete('/team/:id', ownerOnly, async (req, res) => {
    try {
        const memberId = Number(req.params.id);

        if (!(await teamService.removeMember(req.user.id, memberId))) {
            return res.status(404).json({ error: 'Team member not found' });
        }

        closeUserSockets(memberId);
        await recordChange(req.user.id, 'Team member removed');
        return res.status(204).end();
    } catch (error) {
        console.error('Remove team member failed:', error.message);
        return res.status(500).json({ error: 'Failed to remove the team member' });
    }
});

// A wrong password is a 400, not a 401: the session itself is still good.
router.post('/password', passwordLimiter, async (req, res) => {
    const { current_password: current, new_password: next } = req.body || {};

    if (typeof current !== 'string' || !current) {
        return res.status(400).json({ error: 'Enter your current password' });
    }

    const invalid = passwordError(next);
    if (invalid) return res.status(400).json({ error: invalid });

    if (isDemoViewer(req.actor)) {
        return res.status(403).json({ error: 'The demo login cannot be changed' });
    }

    try {
        const token = await accountService.changePassword(req.actor.id, current, next);
        if (!token) return res.status(400).json({ error: 'Current password is incorrect' });

        closeUserSockets(req.actor.id);
        // The history belongs to the account owner.
        if (req.actor.role === 'owner') await recordChange(req.user.id, 'Password changed');
        setSessionCookie(req, res, token);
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

    if (isDemoViewer(req.actor)) {
        return res.status(403).json({ error: 'The demo login cannot be deleted' });
    }

    try {
        // A member deletes only their own login.
        const userId = req.actor.id;

        if (!(await accountService.deleteAccount(userId, password))) {
            return res.status(400).json({ error: 'Password is incorrect' });
        }

        closeUserSockets(userId);
        if (req.actor.role !== 'owner') {
            await recordChange(req.user.id, 'Team member left', `${req.actor.role} member`);
        }
        // The request log must not point at the account that is now gone.
        req.user = undefined;
        clearSessionCookie(req, res);
        return res.json({ message: 'Account deleted' });
    } catch (error) {
        console.error('Delete account failed:', error.message);
        return res.status(500).json({ error: 'Failed to delete account' });
    }
});

// Two-factor sign-in belongs to the person signed in, not to the account.
router.get('/2fa', async (req, res) => {
    try {
        return res.json(await twoFactor.status(req.actor.id));
    } catch (error) {
        console.error('Two-factor status failed:', error.message);
        return res.status(500).json({ error: 'Failed to load two-factor settings' });
    }
});

router.post('/2fa/setup', passwordLimiter, async (req, res) => {
    const { password } = req.body || {};

    if (typeof password !== 'string' || !password) {
        return res.status(400).json({ error: 'Enter your password' });
    }
    if (isDemoViewer(req.actor)) {
        return res.status(403).json({ error: 'The demo login cannot be changed' });
    }

    try {
        if (!(await accountService.checkPassword(req.actor.id, password))) {
            return res.status(400).json({ error: 'Password is incorrect' });
        }

        const result = await twoFactor.setup(req.actor.id, req.actor.email);
        if (!result) return res.status(409).json({ error: 'Two-factor sign-in is already on' });
        return res.json(result);
    } catch (error) {
        console.error('Two-factor setup failed:', error.message);
        return res.status(500).json({ error: 'Failed to start two-factor setup' });
    }
});

router.post('/2fa/enable', passwordLimiter, async (req, res) => {
    try {
        const result = await twoFactor.enable(req.actor.id, req.body?.code);
        if (!result) return res.status(400).json({ error: 'That code is not valid' });

        setSessionCookie(req, res, result.token);
        closeUserSockets(req.actor.id);
        if (req.actor.role === 'owner') await recordChange(req.user.id, 'Two-factor sign-in turned on');
        return res.json(result);
    } catch (error) {
        console.error('Two-factor enable failed:', error.message);
        return res.status(500).json({ error: 'Failed to turn on two-factor sign-in' });
    }
});

router.post('/2fa/disable', passwordLimiter, async (req, res) => {
    const { password, code } = req.body || {};

    if (typeof password !== 'string' || !password || typeof code !== 'string' || !code) {
        return res.status(400).json({ error: 'Enter your password and a code' });
    }

    try {
        if (!(await accountService.checkPassword(req.actor.id, password)) ||
            !(await twoFactor.useCode(req.actor.id, code))) {
            return res.status(400).json({ error: 'Password or code is incorrect' });
        }

        await twoFactor.disable(req.actor.id);
        if (req.actor.role === 'owner') await recordChange(req.user.id, 'Two-factor sign-in turned off');
        return res.json({ enabled: false });
    } catch (error) {
        console.error('Two-factor disable failed:', error.message);
        return res.status(500).json({ error: 'Failed to turn off two-factor sign-in' });
    }
});

router.get('/preferences', async (req, res) => {
    try {
        return res.json(await getPreferences(req.user.id));
    } catch (error) {
        console.error('Get preferences failed:', error.message);
        return res.status(500).json({ error: 'Failed to load preferences' });
    }
});

router.put('/preferences', async (req, res) => {
    try {
        const { error, changed } = await updatePreferences(req.user.id, req.body || {});
        if (error) return res.status(400).json({ error });

        const preferences = await getPreferences(req.user.id);
        await recordChange(
            req.user.id,
            'Preferences changed',
            changed.map((key) => `${key}: ${preferences[key] ?? 'default'}`).join(', ')
        );
        return res.json(preferences);
    } catch (error) {
        console.error('Save preferences failed:', error.message);
        return res.status(500).json({ error: 'Failed to save preferences' });
    }
});

router.get('/history', async (req, res) => {
    try {
        return res.json(await listChanges(req.user.id));
    } catch (error) {
        console.error('Get change history failed:', error.message);
        return res.status(500).json({ error: 'Failed to load history' });
    }
});

module.exports = router;
