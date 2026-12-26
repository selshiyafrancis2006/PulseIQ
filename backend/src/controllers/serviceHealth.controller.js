const { RANGES } = require("../services/serviceHealth.service.js");
const { getOverview } = require("../services/serviceHealthGroups.service.js");
const {
    getServiceHealthDetails
} = require("../services/serviceHealthDetails.service.js");

// The requested range, or null after answering with a 400.
function parseRange(req, res) {
    const range = req.query.range ?? "24h";

    if (typeof range === "string" && Object.hasOwn(RANGES, range)) return range;

    res.status(400).json({
        message: `range must be one of ${Object.keys(RANGES).join(", ")}`
    });
    return null;
}

async function getServiceHealthController(req, res) {
    const range = parseRange(req, res);
    if (!range) return;

    try {
        const { summary, services } = await getOverview(req.user.id, { range });
        res.status(200).json({ summary, services });
    } catch (error) {
        console.error("Service Health Error:", error);
        res.status(500).json({
            message: "Failed to fetch service health."
        });
    }
}

async function getServiceHealthDetailsController(req, res) {
    const range = parseRange(req, res);
    if (!range) return;

    try {
        const details = await getServiceHealthDetails(
            req.user.id,
            req.params.serviceId,
            { range }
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
