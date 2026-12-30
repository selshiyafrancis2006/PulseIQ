const express = require('express');
const request = require('supertest');
const {
    createPasswordCheckLimiter
} = require('../src/middleware/authRateLimit.middleware');

describe('Password-check rate limiter', () => {
    let app;

    beforeEach(() => {
        app = express();

        app.use((req, res, next) => {
            req.user = { id: req.headers['x-test-user'] || 'user-a' };
            next();
        });

        app.post(
            '/check',
            createPasswordCheckLimiter({ limit: 2 }),
            (req, res) => {
                res.status(Number(req.query.status) || 200).json({ ok: true });
            }
        );
    });

    const hit = (user, status = 400) =>
        request(app)
            .post(`/check?status=${status}`)
            .set('x-test-user', user);

    test('blocks the third failed password check for the same user', async () => {
        expect((await hit('user-a')).status).toBe(400);
        expect((await hit('user-a')).status).toBe(400);

        const blocked = await hit('user-a');

        expect(blocked.status).toBe(429);
        expect(blocked.body.error).toBe(
            'Too many attempts. Please wait 15 minutes and try again.'
        );
    });

    test('isolates password-check limits between users', async () => {
        expect((await hit('user-a')).status).toBe(400);
        expect((await hit('user-a')).status).toBe(400);

        expect((await hit('user-b')).status).toBe(400);
    });

    test('does not count successful password checks', async () => {
        for (let i = 0; i < 5; i++) {
            expect((await hit('user-a', 200)).status).toBe(200);
        }

        expect((await hit('user-a')).status).toBe(400);
        expect((await hit('user-a')).status).toBe(400);

        expect((await hit('user-a')).status).toBe(429);
    });
});
