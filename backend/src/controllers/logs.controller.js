const logsService = require("../services/logs.service");
const logAlerts = require("../services/logAlert.service");
const { logsToCsv } = require("../utils/logCsv");
const { LogQueryError, parseLogQuery } = require("../utils/logQuery");

function handle(label, message, action) {
    return async (req, res) => {
        try {
            const filters = parseLogQuery(req.query);

            res.status(200).json(await action(req.user.id, filters));
        } catch (err) {
            if (err instanceof LogQueryError) {
                return res.status(400).json({ message: err.message });
            }

            console.error(`${label}:`, err);

            res.status(500).json({ message });
        }
    };
}

const getLogs = handle("Get Logs", "Failed to fetch logs.", (userId, filters) =>
    logsService.getLogs(userId, filters)
);

const getLogCount = handle("Count Logs", "Failed to count logs.", async (userId, filters) => ({
    count: await logsService.countLogs(userId, filters),
}));

const getLogHistogram = handle(
    "Log Histogram",
    "Failed to load log volume.",
    (userId, filters) => logsService.getHistogram(userId, filters)
);

const getLogPatterns = handle(
    "Log Patterns",
    "Failed to group logs.",
    (userId, filters) => logsService.getPatterns(userId, filters)
);

async function exportLogs(req, res) {
    try {
        const format = req.query.format ?? "csv";

        if (format !== "csv" && format !== "json") {
            return res.status(400).json({ message: "format must be csv or json" });
        }

        const rows = await logsService.exportLogs(req.user.id, parseLogQuery(req.query));

        res.attachment(`pulseiq-logs.${format}`);
        res.send(format === "csv" ? logsToCsv(rows) : JSON.stringify(rows, null, 2));
    } catch (err) {
        if (err instanceof LogQueryError) {
            return res.status(400).json({ message: err.message });
        }

        console.error("Export Logs:", err);
        res.status(500).json({ message: "Failed to export logs." });
    }
}

function alertHandler(action) {
    return async (req, res) => {
        try {
            await action(req, res);
        } catch (err) {
            if (err instanceof LogQueryError) {
                return res.status(400).json({ message: err.message });
            }

            console.error("Log Alerts:", err);
            res.status(500).json({ message: "Log alert request failed." });
        }
    };
}

const listLogAlerts = alertHandler(async (req, res) => {
    res.json(await logAlerts.listRules(req.user.id));
});

const createLogAlert = alertHandler(async (req, res) => {
    res.status(201).json(await logAlerts.createRule(req.user.id, req.body));
});

const deleteLogAlert = alertHandler(async (req, res) => {
    const id = /^[1-9]\d{0,8}$/.test(req.params.id) ? Number(req.params.id) : 0;

    if (!id || !(await logAlerts.deleteRule(req.user.id, id))) {
        return res.status(404).json({ message: "Log alert not found." });
    }

    res.status(204).end();
});

module.exports = {
    getLogPatterns,
    exportLogs,
    listLogAlerts,
    createLogAlert,
    deleteLogAlert,
    getLogs,
    getLogCount,
    getLogHistogram,
};
