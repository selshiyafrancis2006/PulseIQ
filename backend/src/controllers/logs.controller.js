const logsService = require("../services/logs.service");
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

module.exports = {
  getLogs,
  getLogCount,
  getLogHistogram,
};
