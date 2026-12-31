const express = require("express");

const { idParam } = require('../middleware/inputGuard.middleware');
const router = express.Router();
router.param('id', idParam());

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
