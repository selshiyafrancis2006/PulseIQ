const express = require("express");

const router = express.Router();

const {
  getLogs,
  getLogCount,
  getLogHistogram,
  getLogPatterns,
  exportLogs,
  listLogAlerts,
  createLogAlert,
  deleteLogAlert,
} = require("../controllers/logs.controller");

router.get("/", getLogs);
router.get("/count", getLogCount);
router.get("/histogram", getLogHistogram);
router.get("/patterns", getLogPatterns);
router.get("/export", exportLogs);
router.get("/alerts", listLogAlerts);
router.post("/alerts", createLogAlert);
router.delete("/alerts/:id", deleteLogAlert);

module.exports = router;
