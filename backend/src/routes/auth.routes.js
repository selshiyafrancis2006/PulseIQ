const express = require('express');

const router = express.Router();

const {
    registerUser,
    loginUser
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

router.post('/register', registerLimiter, registerUser);

router.post('/login', loginLimiters, loginUser);

router.post('/forgot-password', passwordResetLimiter, forgotPassword);

router.post('/reset-password', passwordResetLimiter, resetPassword);

module.exports = router;