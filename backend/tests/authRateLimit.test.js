const express = require('express');
const request = require('supertest');

const {
    createLoginLimiters,
    createRegisterLimiter,
    createPasswordResetLimiter
} = require('../src/middleware/authRateLimit.middleware');

function createApp(middlewares, handler) {
    const app = express();

    app.set('trust proxy', '172.19.0.10');
    app.use(express.json());

    for (const middleware of middlewares) {
        app.use(middleware);
    }

    app.post('/test', handler);

    return app;
}

const loginHandler = (req, res) => {
    if (req.body.password === 'correct-password') {
        return res.status(200).json({ ok: true });
    }

    return res.status(401).json({ error: 'Invalid credentials' });
};

describe('Authentication rate limits', () => {
    test('blocks repeated failed login attempts for the same IP and email', async () => {
        const app = createApp(
            createLoginLimiters({ perAccount: 2, perIp: 10 }),
            loginHandler
        );

        const payload = {
            email: 'student@example.test',
            password: 'wrong-password'
        };

        expect((await request(app).post('/test').send(payload)).status).toBe(401);
        expect((await request(app).post('/test').send(payload)).status).toBe(401);

        const blocked = await request(app).post('/test').send(payload);

        expect(blocked.status).toBe(429);
        expect(blocked.body.error).toMatch(/Too many failed sign-in attempts/);
    });

    test('successful logins do not consume the failed-login allowance', async () => {
        const app = createApp(
            createLoginLimiters({ perAccount: 2, perIp: 10 }),
            loginHandler
        );

        const payload = {
            email: 'student@example.test',
            password: 'correct-password'
        };

        expect((await request(app).post('/test').send(payload)).status).toBe(200);
        expect((await request(app).post('/test').send(payload)).status).toBe(200);

        payload.password = 'wrong-password';

        expect((await request(app).post('/test').send(payload)).status).toBe(401);
        expect((await request(app).post('/test').send(payload)).status).toBe(401);

        const blocked = await request(app).post('/test').send(payload);
        expect(blocked.status).toBe(429);
    });

    test('IP-wide login limit applies across different email addresses', async () => {
        const app = createApp(
            createLoginLimiters({ perAccount: 10, perIp: 2 }),
            loginHandler
        );

        for (const email of ['one@example.test', 'two@example.test']) {
            const response = await request(app)
                .post('/test')
                .send({ email, password: 'wrong-password' });

            expect(response.status).toBe(401);
        }

        const blocked = await request(app)
            .post('/test')
            .send({ email: 'three@example.test', password: 'wrong-password' });

        expect(blocked.status).toBe(429);
    });

    test('untrusted forwarded headers cannot bypass the IP-wide login limit', async () => {
        const app = createApp(
            createLoginLimiters({ perAccount: 10, perIp: 2 }),
            loginHandler
        );

        for (const spoofedIp of ['198.51.100.10', '203.0.113.20']) {
            const response = await request(app)
                .post('/test')
                .set('X-Forwarded-For', spoofedIp)
                .send({ email: 'student@example.test', password: 'wrong-password' });

            expect(response.status).toBe(401);
        }

        const blocked = await request(app)
            .post('/test')
            .set('X-Forwarded-For', '192.0.2.30')
            .send({ email: 'student@example.test', password: 'wrong-password' });

        expect(blocked.status).toBe(429);
    });

    test('registration attempts are rate limited', async () => {
        const app = createApp(
            [createRegisterLimiter({ limit: 2 })],
            (req, res) => res.status(201).json({ ok: true })
        );

        expect((await request(app).post('/test')).status).toBe(201);
        expect((await request(app).post('/test')).status).toBe(201);

        const blocked = await request(app).post('/test');

        expect(blocked.status).toBe(429);
        expect(blocked.body.error).toMatch(/Too many registration attempts/);
    });

    test('password reset attempts are rate limited', async () => {
        const app = createApp(
            [createPasswordResetLimiter({ limit: 2 })],
            (req, res) => res.status(200).json({ ok: true })
        );

        expect((await request(app).post('/test')).status).toBe(200);
        expect((await request(app).post('/test')).status).toBe(200);

        const blocked = await request(app).post('/test');

        expect(blocked.status).toBe(429);
        expect(blocked.body.error).toMatch(/Too many password reset attempts/);
    });
});
