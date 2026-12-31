// Every route behind sign-in refuses anonymous callers, and every write refuses
// viewers. New routes are picked up from the routers without editing this file.
const request = require('supertest');
const { app } = require('../src/app');
const pool = require('../src/config/db');

const ROUTERS = {
    '/api/configuration': require('../src/routes/configuration.routes'),
    '/api/account': require('../src/routes/account.routes'),
    '/api/status-pages': require('../src/routes/statusPage.routes'),
    '/api/api-tests': require('../src/routes/apiTest.routes'),
    '/api/monitors': require('../src/routes/monitor.routes'),
    '/api/service-health': require('../src/routes/serviceHealth.routes'),
    '/api/logs': require('../src/routes/logs.routes'),
    '/api/hosts': require('../src/routes/hosts.routes'),
    '/api/apm': require('../src/routes/apm.routes'),
    '/api/anomalies': require('../src/routes/anomaly.routes'),
    '/api/dashboards': require('../src/routes/dashboard.routes'),
    '/api/notification-channels': require('../src/routes/notificationChannels.routes'),
    '/api/maintenance-windows': require('../src/routes/maintenanceWindows.routes')
};
// Mounted directly on /api.
const SHARED = [require('../src/routes/metrics.routes'), require('../src/routes/alerts.routes')];

const routesOf = (prefix, router) => router.stack
    .filter((layer) => layer.route)
    .flatMap((layer) => Object.keys(layer.route.methods).map((method) => ({
        method,
        path: `${prefix}${layer.route.path}`.replace(/:\w+/g, '1').replace(/\/$/, '')
    })));

const ROUTES = [
    ...Object.entries(ROUTERS).flatMap(([prefix, router]) => routesOf(prefix, router)),
    ...SHARED.flatMap((router) => routesOf('/api', router))
];

// Writes a viewer is meant to have.
const VIEWER_MAY = [
    'post /api/account/password', 'delete /api/account', 'post /api/alert-rules/preview',
    // Two-factor sign-in protects the viewer's own login.
    'post /api/account/2fa/setup', 'post /api/account/2fa/enable', 'post /api/account/2fa/disable'
];
const WRITES = ROUTES.filter((r) => r.method !== 'get' && !VIEWER_MAY.includes(`${r.method} ${r.path}`));

const EMAILS = ['authz-owner@example.com', 'authz-viewer@example.com'];
const clean = () => pool.query('DELETE FROM users WHERE email = ANY($1)', [EMAILS]);
let viewer;

beforeAll(async () => {
    await clean();
    const owner = await request(app).post('/api/auth/register')
        .send({ email: EMAILS[0], password: 'Passw0rd!long' });
    await request(app).post('/api/account/team').set('Authorization', `Bearer ${owner.body.token}`)
        .send({ email: EMAILS[1], password: 'Passw0rd!long', role: 'viewer', current_password: 'Passw0rd!long' })
        .expect(201);
    const login = await request(app).post('/api/auth/login')
        .send({ email: EMAILS[1], password: 'Passw0rd!long' });
    viewer = `Bearer ${login.body.token}`;
});

afterAll(async () => {
    await clean();
    await pool.end();
});

test('the route list is not empty', () => {
    expect(ROUTES.length).toBeGreaterThan(80);
});

test.each(ROUTES)('$method $path needs a signed-in user', async ({ method, path }) => {
    const res = await request(app)[method](path);
    expect(res.status).toBe(401);
});

test.each(WRITES)('$method $path is refused to a viewer', async ({ method, path }) => {
    const res = await request(app)[method](path).set('Authorization', viewer).send({});
    expect(res.status).toBe(403);
});
