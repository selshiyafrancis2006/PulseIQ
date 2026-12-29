const { app, pool, request, resetDb, createUser, authHeader } = require('./helpers');

const BIG = '99999999999';
let auth;

beforeAll(async () => {
    await resetDb();
    auth = authHeader((await createUser()).token);
});

afterAll(async () => {
    await pool.end();
});

test.each([
    ['delete', `/api/monitors/${BIG}`],
    ['get', '/api/dashboards/abc'],
    ['get', '/api/dashboards/0'],
    ['get', '/api/dashboards/-1'],
    ['get', '/api/dashboards/1.5'],
    ['delete', `/api/alert-rules/${BIG}`],
    ['get', `/api/apm/traces?host_id=${BIG}`],
    ['get', '/api/apm/traces?host_id=abc'],
    ['get', '/api/alerts/history?search=a%00b'],
    ['get', '/api/alerts?offset=1e30'],
    ['get', '/api/public/status/a%00b']
])('%s %s is refused, not a server error', async (method, url) => {
    const response = await request(app)[method](url).set(auth);

    expect(response.status).toBe(400);
});

test('an oversized host ID is not found', async () => {
    expect((await request(app).get(`/api/hosts/${BIG}`).set(auth)).status).toBe(404);
    expect((await request(app).get(`/api/hosts/${BIG}/processes`).set(auth)).status).toBe(404);
});

test.each([
    ['/api/monitors', { name: 'a\u0000b', url: 'https://example.com' }],
    ['/api/maintenance-windows', { host_id: Number(BIG) }],
    ['/api/dashboards', { name: 42 }],
    ['/api/dashboards', { name: 'x'.repeat(256) }],
    ['/api/auth/login', { email: 'a\u0000b', password: 'password123' }]
])('POST %s refuses input the database cannot store', async (url, body) => {
    const response = await request(app).post(url).set(auth).send(body);

    expect(response.status).toBe(400);
});
