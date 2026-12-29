const request = require('supertest');
const WebSocket = require('ws');
const pool = require('../src/config/db');
const { app, server } = require('../src/app');
const service = require('../src/services/passwordReset.service');

const email = `reset-${Date.now()}@example.test`;
let userId;
let session;

beforeAll(async () => {
    const res = await request(app)
        .post('/api/auth/register')
        .send({ email, password: 'old-password' });
    session = res.body.token;
    userId = (await service.findUsers(email))[0].id;
});

afterAll(async () => {
    await pool.query('DELETE FROM users WHERE id = $1', [userId]);
    await pool.end();
});

const tokenFrom = (link) => link.split('#token=')[1];
const reset = (token, password) =>
    request(app).post('/api/auth/reset-password').send({ token, password });

test('a link changes the password once and ends old sessions', async () => {
    const token = tokenFrom(await service.createResetLink(userId));

    expect((await reset(token, 'new-password')).status).toBe(200);
    expect((await reset(token, 'another-password')).status).toBe(400);

    const old = await request(app).get('/api/hosts').set('Authorization', `Bearer ${session}`);
    expect(old.status).toBe(401);

    const login = await request(app).post('/api/auth/login').send({ email, password: 'new-password' });
    expect(login.status).toBe(200);
});

test('an expired or replaced link is refused', async () => {
    const first = tokenFrom(await service.createResetLink(userId));
    const second = tokenFrom(await service.createResetLink(userId));
    expect((await reset(first, 'new-password')).status).toBe(400);

    await pool.query(
        "UPDATE password_reset_tokens SET expires_at = NOW() - INTERVAL '1 second' WHERE user_id = $1",
        [userId]
    );
    expect((await reset(second, 'new-password')).status).toBe(400);
});

test('a reset closes live connections that are already open', async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

    const login = await request(app).post('/api/auth/login').send({ email, password: 'new-password' });
    const socket = new WebSocket(
        `ws://127.0.0.1:${server.address().port}/ws?channel=logs&token=${login.body.token}`
    );
    const closed = new Promise((resolve) => socket.once('close', resolve));

    try {
        await new Promise((resolve, reject) => {
            socket.once('open', resolve);
            socket.once('error', reject);
        });
        // The server checks the session after the socket opens.
        await new Promise((resolve) => setTimeout(resolve, 200));

        const token = tokenFrom(await service.createResetLink(userId));
        expect((await reset(token, 'newer-password')).status).toBe(200);

        // 1006: the server dropped the connection.
        await expect(closed).resolves.toBe(1006);
    } finally {
        socket.terminate();
        await new Promise((resolve) => server.close(resolve));
    }
});
