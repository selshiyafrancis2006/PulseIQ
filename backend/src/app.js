const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const http = require('http');
const { WebSocketServer } = require('ws');
const pool = require('./config/db');
const { URL } = require('url');
const jwt = require('jsonwebtoken');
const JWT_SECRET = require('./config/jwt');
const corsConfig = require('./config/cors');
const corsOptions = corsConfig;
const { isOriginAllowed, isSameHost, isTrustedOrigin } = corsConfig;
const { readSessionCookie } = require('./utils/sessionCookie');

const {
    setWSS
} = require('./services/websocket.service');

// Routes
const monitorRoutes = require('./routes/monitor.routes');
const heartbeatRoutes = require('./routes/heartbeat.routes');
const metricsRoutes = require('./routes/metrics.routes');
const alertsRoutes = require('./routes/alerts.routes');
const authRoutes = require('./routes/auth.routes');
const serviceHealthRoutes = require('./routes/serviceHealth.routes');
const loggerMiddleware = require("./middleware/logger.middleware");
const authenticate = require("./middleware/auth.middleware");
const agentRoutes = require('./routes/agent.routes');
const logsRoutes = require("./routes/logs.routes");
const hostsRoutes = require('./routes/hosts.routes');
const apmRoutes = require('./routes/apm.routes');
const anomalyRoutes = require('./routes/anomaly.routes');
const dashboardRoutes = require('./routes/dashboard.routes');
const { inputGuard } = require('./middleware/inputGuard.middleware');
const agentRateLimit = require('./middleware/agentRateLimit.middleware');
const { publicStatusLimiter } = require('./middleware/publicRateLimit.middleware');
const notificationChannelRoutes = require('./routes/notificationChannels.routes');
const maintenanceWindowRoutes = require('./routes/maintenanceWindows.routes');
const publicStatusPageRoutes = require('./routes/publicStatusPage.routes');
const statusPageRoutes = require('./routes/statusPage.routes');
const apiTestRoutes = require('./routes/apiTest.routes');
const prometheusRoutes = require('./routes/prometheus.routes');
const configurationRoutes = require('./routes/configuration.routes');
const accountRoutes = require('./routes/account.routes');
const { findSession } = require('./services/session.service');
const requestId = require('./middleware/requestId.middleware');
const { requestContext } = require('./utils/logger');
const { isDraining } = require('./services/lifecycle.service');

const app = express();
// Behind a TLS-terminating reverse proxy, set TRUST_PROXY=1 so req.ip and
// protocol detection reflect the real client instead of the proxy.
if (process.env.TRUST_PROXY) {
    const trustProxy = process.env.TRUST_PROXY;
    app.set('trust proxy', /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);
}
const server = http.createServer(app);
const wss = new WebSocketServer({
    server,
    verifyClient(info, done) {
        if (!isOriginAllowed(info.origin) && !isSameHost(info.origin, info.req.headers.host)) {
            return done(false, 403, 'Origin not allowed');
        }

        return done(true);
    }
});

// Initialize websocket service
setWSS(wss);

// Middleware
app.use(requestId);
app.use(helmet());
app.use(cors((req, callback) => callback(null, {
    ...corsOptions,
    credentials: isTrustedOrigin(req.headers.origin, req.headers.host)
})));
app.use(express.json({ limit: '1mb' }));
// Body parsing can lose the async context that holds the request ID.
app.use((req, res, next) => requestContext.run({ requestId: req.id }, next));
app.use('/api/agent', agentRateLimit, agentRoutes);
// Agent payloads are cleaned field by field, so they are not refused here.
app.use(inputGuard);
app.use(loggerMiddleware);
app.use('/metrics', prometheusRoutes);

// Routes
// Public â€” no auth required
app.use('/api/auth', authRoutes);
app.use('/api/public/status', publicStatusLimiter, publicStatusPageRoutes);
app.use('/api/heartbeat', heartbeatRoutes);

// Protected â€” requires a valid JWT
app.use('/api/configuration', authenticate, configurationRoutes);
app.use('/api/account', authenticate, accountRoutes);
app.use('/api/status-pages', authenticate, statusPageRoutes);
app.use('/api/api-tests', authenticate, apiTestRoutes);
app.use('/api/monitors', authenticate, monitorRoutes);
app.use('/api', authenticate, metricsRoutes);
app.use('/api', authenticate, alertsRoutes);
app.use('/api/service-health', authenticate, serviceHealthRoutes);
app.use("/api/logs", authenticate, logsRoutes);
app.use('/api/hosts', authenticate, hostsRoutes);
app.use('/api/apm', authenticate, apmRoutes);
app.use('/api/anomalies', authenticate, anomalyRoutes);
app.use('/api/dashboards', authenticate, dashboardRoutes);
app.use('/api/notification-channels', authenticate, notificationChannelRoutes);
app.use('/api/maintenance-windows', authenticate, maintenanceWindowRoutes);

// Health Route
app.get('/', (req, res) => {
    res.json({ message: 'PulseIQ backend is running!' });
});

// Liveness: the process is up, whatever the database is doing.
app.get('/health/live', (req, res) => {
    res.json({ status: 'alive' });
});

// Readiness requires a working database connection.
// Migrations complete before the server starts in Docker.
app.get('/ready', async (req, res) => {
    if (isDraining()) return res.status(503).json({ status: 'draining' });

    try {
        await pool.query('SELECT 1');
        res.status(200).json({ status: 'ready' });
    } catch (error) {
        res.status(503).json({ status: 'not_ready' });
    }
});

// WebSocket Connection
// Metrics are pushed to clients via broadcastMetrics() from metric.job.js
// and agent.routes.js â€” no per-client polling here.
wss.on('connection', async (ws, req) => {

    // Without a listener, one malformed frame would crash the whole process.
    ws.on('error', (error) => {
        console.error('WebSocket client error:', error.message);
    });

    let searchParams;

    try {
        // Only the query string is needed, so the client's Host header is not used.
        ({ searchParams } = new URL(req.url, 'http://localhost'));
    } catch {
        ws.close(4400, 'Invalid request');
        return;
    }
    // The web app's cookie arrives with the upgrade request; API clients may
    // still pass ?token=.
    const token = searchParams.get('token') || readSessionCookie(req);
    const hostId = searchParams.get('host_id');

    if (!token) {
        ws.close(4401, 'Missing auth token');
        return;
    }

    let decoded;

    try {
        decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    } catch (err) {
        ws.close(4401, 'Invalid or expired token');
        return;
    }

    let session;

    try {
        session = await findSession(decoded);
        if (!session) {
            ws.close(4401, 'Invalid or expired token');
            return;
        }
    } catch (err) {
        console.error('WebSocket session check failed:', err.message);
        ws.close(1011, 'Internal error');
        return;
    }

    ws.userId = session.ownerId;
    ws.actorId = decoded.id;

    // Log notices are per user, not per host.
    if (searchParams.get('channel') === 'logs') {
        ws.channel = 'logs';
        return;
    }

    if (!hostId || Number.isNaN(Number(hostId))) {
        ws.close(4400, 'Missing or invalid host_id');
        return;
    }

    try {

        const ownership = await pool.query(
            'SELECT id FROM hosts WHERE id = $1 AND user_id = $2',
            [Number(hostId), session.ownerId]
        );

        if (ownership.rows.length === 0) {
            ws.close(4403, 'Host not found');
            return;
        }

    } catch (err) {
        console.error('WebSocket ownership check failed:', err);
        ws.close(1011, 'Internal error');
        return;
    }

    ws.hostId = Number(hostId);
    // 'processes' asks for process notices instead of metric samples
    ws.channel = searchParams.get('channel') === 'processes' ? 'processes' : 'metrics';

    console.log(`Client connected via WebSocket (host_id: ${ws.hostId})`);

    ws.on('close', () => {
        console.log(`Client disconnected (host_id: ${ws.hostId})`);
    });
});

// Start metrics job
// Start background jobs (skipped under test so they don't run or hold the process open)
if (process.env.NODE_ENV !== 'test') {
    (async () => {
        try {
            await import('./jobs/uptime.job.js');
            console.log('Uptime job registered');

            await import('./jobs/apiTest.job.js');
            console.log('API test scheduler registered');

            await import('./jobs/rollup.job.js');
            console.log('Rollup job registered');

            await import('./jobs/baseline.job.js');
            console.log('Baseline job registered');

            await import('./jobs/apm.job.js');
            console.log('APM alert job registered');

            await import('./jobs/tracing.job.js');
            console.log('Tracing retention job registered');

            await import('./jobs/alertNotification.job.js');
            console.log('Alert notification retry job registered');

            await import('./jobs/alertNoData.job.js');
            console.log('Alert no-data job registered');

            await import('./jobs/serviceGroupAlert.job.js');
            console.log('Service group alert job registered');

            await import('./jobs/maintenance.job.js');
            console.log('Recurring maintenance job registered');

            await import('./jobs/logRetention.job.js');
            console.log('Log retention job registered');

            await import('./jobs/logAlert.job.js');
            console.log('Log alert job registered');

            await import('./jobs/statusPageEmail.job.js');
            console.log('Status page email job registered');

            await import('./jobs/rateLimitCleanup.job.js');
            console.log('Rate limit cleanup job registered');
        } catch (err) {
            console.error('Failed to register background jobs:', err);
        }
    })();
}


app.use((err, req, res, next) => {
    if (err?.type === 'entity.too.large') {
        return res.status(413).json({ error: 'Request body is too large' });
    }

    if (err instanceof SyntaxError && err?.status === 400 && 'body' in err) {
        return res.status(400).json({ error: 'Invalid JSON request body' });
    }

    return next(err);
});
module.exports = {
    app,
    server,
    wss
};

