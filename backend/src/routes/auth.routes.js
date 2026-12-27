const express = require('express');

const router = express.Router();

const {
    registerUser,
    loginUser
} = require('../controllers/auth.controller');
const {
    loginLimiters,
    registerLimiter
} = require('../middleware/authRateLimit.middleware');

router.post('/register', registerLimiter, registerUser);

router.post('/login', loginLimiters, loginUser);

module.exports = router;