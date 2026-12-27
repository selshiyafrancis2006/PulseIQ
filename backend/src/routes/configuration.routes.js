const express = require('express');

const { getConfiguration } = require('../controllers/configuration.controller');

const router = express.Router();

router.get('/', getConfiguration);

module.exports = router;
