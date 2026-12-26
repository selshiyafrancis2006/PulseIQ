const express = require("express");

const {
    getServiceHealthController,
    getServiceHealthDetailsController
} = require("../controllers/serviceHealth.controller");

const router = express.Router();

router.get("/", getServiceHealthController);
router.get("/:serviceId", getServiceHealthDetailsController);

module.exports = router;
