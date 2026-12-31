const pool = require("../config/db");
const { cleanUrl, truncate, isRoutineRequest } = require("../utils/logSanitize");
const { notifyLogs } = require("../services/websocket.service");

async function loggerMiddleware(req, res, next) {
    // Avoid asynchronous database log writes racing with test database cleanup.
    if (process.env.NODE_ENV === "test") {
        return next();
    }

    // Avoid logging log fetching requests
    if (req.originalUrl.startsWith("/api/logs")) {
        return next();
    }

    const startTime = Date.now();

    res.on("finish", async () => {
        try {
            const responseTime = Date.now() - startTime;

            // LOG_POLLING_REQUESTS=true keeps routine polling in the logs.
            if (
                process.env.LOG_POLLING_REQUESTS !== "true" &&
        isRoutineRequest({
            method: req.method,
            url: req.originalUrl,
            status: res.statusCode,
            durationMs: responseTime,
        })
            ) {
                return;
            }

            // logUserId is the account a failed login was aimed at.
            const userId = req.user?.id ?? req.logUserId ?? null;
            const url = cleanUrl(req.originalUrl);
            const method = truncate(req.method, 10);

            await pool.query(
                `
        INSERT INTO logs (
          level,
          service,
          source,
          method,
          endpoint,
          status_code,
          response_time_ms,
          ip_address,
          message,
          user_id
        )
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        `,
                [
                    res.statusCode >= 500
                        ? "ERROR"
                        : res.statusCode >= 400
                            ? "WARN"
                            : "INFO",

                    "PulseIQ Backend",

                    "Express",

                    method,

                    url,

                    res.statusCode,

                    responseTime,

                    truncate(req.ip, 50),

                    `${method} ${url} responded with ${res.statusCode}`,

                    userId, // null for other pre-auth requests (register, unknown email)
                ]
            );

            if (userId) notifyLogs(userId);
        } catch (err) {
            console.error(
                "Logger Middleware:",
                err.message
            );
        }
    });

    next();
}

module.exports = loggerMiddleware;