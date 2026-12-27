const express = require('express');
const request = require('supertest');

const {
    createLoginLimiters,
    createRegisterLimiter
} = require('../src/middleware/authRateLimit.middleware');
const { createChannelTestLimiter } = require('../src/middleware/channelTestRateLimit.middleware');
const { app, pool, resetDb, createUser, authHeader } = require('./helpers');

afterAll(async () => {
    await pool.end();
});

function loginApp(limits) {
    const server = express();

    server.use(express.json());
    server.post('/login', createLoginLimiters(limits), (req, res) =>
        res.sendStatus(req.body.password === 'right' ? 200 : 401));

    return server;
}

const signIn = (server, email, password = 'wrong') =>
    request(server).post('/login').send({ email, password });

describe('login limits', () => {
    test('stops repeated failures for one account, whatever the letter case', async () => {
        const server = loginApp({ perAccount: 2, perIp: 100 });

        expect((await signIn(server, 'a@test.dev')).status).toBe(401);
        expect((await signIn(server, 'A@test.dev ')).status).toBe(401);

        const blocked = await signIn(server, 'a@test.dev', 'right');

        expect(blocked.status).toBe(429);
        expect(blocked.body.error).toMatch(/Too many failed sign-in attempts/);
        expect((await signIn(server, 'b@test.dev')).status).toBe(401);
    });

    test('does not count successful sign-ins', async () => {
        const server = loginApp({ perAccount: 2, perIp: 2 });

        for (let i = 0; i < 5; i += 1) {
            expect((await signIn(server, 'a@test.dev', 'right')).status).toBe(200);
        }
    });

    test('stops one address trying many accounts', async () => {
        const server = loginApp({ perAccount: 100, perIp: 2 });

        await signIn(server, 'a@test.dev');
        await signIn(server, 'b@test.dev');

        expect((await signIn(server, 'c@test.dev')).status).toBe(429);
    });
});

test('limits registrations per address', async () => {
    const server = express();
    server.post('/register', createRegisterLimiter({ limit: 1 }), (req, res) => res.sendStatus(200));

    expect((await request(server).post('/register')).status).toBe(200);
    expect((await request(server).post('/register')).status).toBe(429);
});

test('limits test notifications per user', async () => {
    const server = express();
    server.post(
        '/test/:user',
        (req, res, next) => { req.user = { id: req.params.user }; next(); },
        createChannelTestLimiter(1),
        (req, res) => res.sendStatus(200)
    );

    expect((await request(server).post('/test/1')).status).toBe(200);
    expect((await request(server).post('/test/1')).status).toBe(429);
    expect((await request(server).post('/test/2')).status).toBe(200);
});

test('the real routes are limited', async () => {
    await resetDb();
    const user = await createUser();
    const headers = [
        await request(app).post('/api/auth/login').send({ email: user.email, password: 'x' }),
        await request(app).post('/api/auth/register').send({}),
        await request(app).post('/api/notification-channels/999999/test').set(authHeader(user.token))
    ].map((res) => res.headers['ratelimit-policy']);

    expect(headers[0]).toContain('login-account');
    expect(headers[1]).toContain('register');
    expect(headers[2]).toBeDefined();
});

test('reports the real retention settings to signed-in users only', async () => {
    const user = await createUser();

    expect((await request(app).get('/api/configuration')).status).toBe(401);

    const res = await request(app).get('/api/configuration').set(authHeader(user.token));

    expect(res.status).toBe(200);
    expect(res.body.retention).toContainEqual({ label: 'Logs', days: 7 });
    expect(typeof res.body.prometheus_enabled).toBe('boolean');
});
