const express = require('express');
const request = require('supertest');

describe('Agent rate limiter (real middleware)', () => {
    let app;

    beforeEach(() => {
        jest.resetModules();

        const agentRateLimit = require('../src/middleware/agentRateLimit.middleware');

        app = express();
        app.use('/api/agent', agentRateLimit, (req, res) => {
            res.status(200).json({ ok: true });
        });
    });

    const hit = (key) =>
        request(app).get('/api/agent/ping').set('x-api-key', key);

    test('one key is limited without throttling another key on the same IP', async () => {
        for (let i = 0; i < 120; i++) {
            expect((await hit('key-a')).status).toBe(200);
        }

        const blocked = await hit('key-a');

        expect(blocked.status).toBe(429);
        expect(blocked.body.error).toBe(
            'Too many agent requests. Please retry later.'
        );

        expect((await hit('key-b')).status).toBe(200);
    });

    test('IP-wide backstop blocks requests across rotating API keys', async () => {
        for (let i = 0; i < 600; i++) {
            expect((await hit(`rotating-key-${i}`)).status).toBe(200);
        }

        const blocked = await hit('rotating-key-over-limit');

        expect(blocked.status).toBe(429);
        expect(blocked.body.error).toBe(
            'Too many agent requests. Please retry later.'
        );
    });
});
