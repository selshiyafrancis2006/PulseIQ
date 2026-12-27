const express = require("express");

const router = express.Router();

const {
  getLogs,
  getLogCount,
  getLogHistogram,
} = require("../controllers/logs.controller");

router.get("/", getLogs);
router.get("/count", getLogCount);
router.get("/histogram", getLogHistogram);

module.exports = router;
