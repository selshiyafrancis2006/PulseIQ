const {
    RANGES,
    getServiceHealth
} = require("../services/serviceHealth.service.js");
const {
    getServiceHealthDetails
} = require("../services/serviceHealthDetails.service.js");

async function getServiceHealthController(req, res) {
    const range = req.query.range ?? "24h";

    if (typeof range !== "string" || !Object.hasOwn(RANGES, range)) {
        return res.status(400).json({
            message: `range must be one of ${Object.keys(RANGES).join(", ")}`
        });
    }

    try {
        const data = await getServiceHealth(req.user.id, { range });
        res.status(200).json(data);
    } catch (error) {
        console.error("Service Health Error:", error);
        res.status(500).json({
            message: "Failed to fetch service health."
        });
    }
}

async function getServiceHealthDetailsController(req, res) {
    try {
        const details = await getServiceHealthDetails(
            req.user.id,
            req.params.serviceId
        );

        if (!details) {
            return res.status(404).json({
                message: "Service not found."
            });
        }

        return res.status(200).json(details);
    } catch (error) {
        console.error("Service Health Details Error:", error);
        return res.status(500).json({
            message: "Failed to fetch service details."
        });
    }
}

module.exports = {
    getServiceHealthController,
    getServiceHealthDetailsController
};
