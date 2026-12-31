const express = require('express');

const router = express.Router();

const {
    getRegistrationStatus,
    registerUser,
    loginUser,
    logoutUser
} = require('../controllers/auth.controller');
const {
    loginLimiters,
    registerLimiter,
    passwordResetLimiter
} = require('../middleware/authRateLimit.middleware');
const {
    forgotPassword,
    resetPassword
} = require('../controllers/passwordReset.controller');

router.get('/registration', getRegistrationStatus);

router.post('/register', registerLimiter, registerUser);

router.post('/login', loginLimiters, loginUser);

router.post('/logout', logoutUser);

router.post('/forgot-password', passwordResetLimiter, forgotPassword);

router.post('/reset-password', passwordResetLimiter, resetPassword);

module.exports = router;