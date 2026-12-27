const express = require("express");

const router = express.Router();

const {
  getLogs,
  getLogCount,
} = require("../controllers/logs.controller");

router.get("/", getLogs);
router.get("/count", getLogCount);

module.exports = router;
