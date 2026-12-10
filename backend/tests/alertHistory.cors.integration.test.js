// The browser only lets a cross-origin page read X-Export-Truncated when the
// server lists it in Access-Control-Expose-Headers.
const { pool, resetDb, createUser, request, app, authHeader } = require('./helpers');

beforeEach(async () => {
    await resetDb();
});

afterAll(async () => {
    await pool.end();
});

describe('Alert History export CORS', () => {
    test('exposes X-Export-Truncated to a cross-origin page', async () => {
        const user = await createUser();

        const response = await request(app)
            .get('/api/alerts/history/export')
            .set(authHeader(user.token))
            .set('Origin', 'http://localhost:5173');

        expect(response.status).toBe(200);
        expect(response.headers['x-export-truncated']).toBe('false');
        expect(response.headers['access-control-expose-headers'])
            .toMatch(/x-export-truncated/i);
    });
});