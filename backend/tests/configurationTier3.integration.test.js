jest.mock('nodemailer', () => ({ createTransport: jest.fn() }));
jest.mock('../src/services/httpCheck.service', () => ({
    checkHttp: jest.fn(async () => ({ statusCode: 200 }))
}));
jest.mock('../src/services/urlSecurity.service', () => ({
    ...jest.requireActual('../src/services/urlSecurity.service'),
    validatePublicHttpUrl: jest.fn(async () => {})
}));

const crypto = require('crypto');
const nodemailer = require('nodemailer');

const { app, pool, request, resetDb, createUser, authHeader } = require('./helpers');
const { checkHttp } = require('../src/services/httpCheck.service');
const { cleanupLogs } = require('../src/services/logRetention.service');
const { notifyUser } = require('../src/services/notification.service');
const { recordChange } = require('../src/services/configHistory.service');

const channels = '/api/notification-channels';
const api = (user, method, url, body) =>
    request(app)[method](url).set(authHeader(user.token)).send(body);
const preferences = (user, body) => api(user, 'put', '/api/account/preferences', body);
const history = async (user) => (await api(user, 'get', '/api/account/history')).body;
const addWebhook = (user) =>
    api(user, 'post', channels, { type: 'webhook', name: 'Hook', url: 'https://example.com/h' });

const event = {
    type: 'DOWN',
    monitor: { id: null, name: 'Site', url: 'https://example.com' },
    occurredAt: '2026-01-15T00:00:00.000Z'
};

beforeEach(async () => {
    await resetDb();
    checkHttp.mockClear();
});

afterAll(async () => {
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_FROM;
    delete process.env.LOG_RETENTION_DAYS;
    await pool.end();
});

describe('preferences', () => {
    test('are validated, saved and kept per user', async () => {
        const user = await createUser('a@test.dev');
        const other = await createUser('b@test.dev');

        for (const body of [
            {}, { nope: 1 }, { timezone: 'Mars/Base' },
            { log_retention_days: 0 }, { log_retention_days: 1.5 }, { log_retention_days: 8 }
        ]) {
            expect((await preferences(user, body)).status).toBe(400);
        }

        const saved = await preferences(user, { timezone: 'Asia/Kolkata', log_retention_days: 3 });
        expect(saved.body).toEqual({
            timezone: 'Asia/Kolkata', log_retention_days: 3, server_log_retention_days: 7
        });
        expect((await api(other, 'get', '/api/account/preferences')).body.timezone).toBeNull();

        const reset = await preferences(user, { log_retention_days: null });
        expect(reset.body).toMatchObject({ timezone: 'Asia/Kolkata', log_retention_days: null });
    });

    test('a shorter log period deletes only that user\'s older logs', async () => {
        const short = await createUser('a@test.dev');
        const normal = await createUser('b@test.dev');

        for (const user of [short, normal]) {
            await pool.query(
                `INSERT INTO logs (user_id, level, message, created_at)
                 SELECT $1, 'INFO', age::text, NOW() - make_interval(days => age)
                 FROM unnest(ARRAY[1, 3, 10]) AS age`,
                [user.id]
            );
        }
        await preferences(short, { log_retention_days: 2 });

        await cleanupLogs({ days: 7, batchSize: 1 });

        const kept = async (user) => (await pool.query(
            'SELECT message FROM logs WHERE user_id = $1 ORDER BY id', [user.id]
        )).rows.map((row) => row.message);

        expect(await kept(short)).toEqual(['1']);
        expect(await kept(normal)).toEqual(['1', '3']);
    });

    test('the time zone is used in email but not in webhook JSON', async () => {
        const sendMail = jest.fn().mockResolvedValue({});
        nodemailer.createTransport.mockReturnValue({ sendMail, close: jest.fn() });
        process.env.SMTP_HOST = 'smtp.test.invalid';
        process.env.SMTP_FROM = 'pulseiq@test.invalid';

        const user = await createUser();
        await addWebhook(user);
        await pool.query(
            `INSERT INTO notification_channels (user_id, type, name, email, email_verified_at)
             VALUES ($1, 'email', 'Mail', 'ops@test.dev', NOW())`,
            [user.id]
        );
        await preferences(user, { timezone: 'Asia/Kolkata' });

        await notifyUser(user.id, event);

        expect(sendMail.mock.calls[0][0].text).toContain('15 Jan 2026, 05:30:00 GMT+5:30');
        expect(JSON.parse(checkHttp.mock.calls[0][0].body).occurred_at).toBe(event.occurredAt);
    });
});

describe('webhook signing', () => {
    const verify = (secret, { headers, body }) => {
        const [, time, digest] = headers['X-PulseIQ-Signature'].match(/^t=(\d+),v1=([0-9a-f]{64})$/);
        return crypto.createHmac('sha256', secret).update(`${time}.${body}`).digest('hex') === digest;
    };

    test('signs with a secret that is shown once and can be replaced', async () => {
        const user = await createUser();
        const created = await addWebhook(user);
        const { id, signing_secret: first } = created.body;

        expect(first).toMatch(/^whsec_[0-9a-f]{64}$/);
        const listed = (await api(user, 'get', channels)).body[0];
        expect(listed.signed).toBe(true);
        expect(listed.signing_secret).toBeUndefined();
        const stored = await pool.query('SELECT signing_secret FROM notification_channels');
        expect(stored.rows[0].signing_secret).not.toContain(first);

        await api(user, 'post', `${channels}/${id}/test`);
        expect(verify(first, checkHttp.mock.calls[0][0])).toBe(true);

        const second = (await api(user, 'post', `${channels}/${id}/signing-secret`)).body.signing_secret;
        await notifyUser(user.id, event);
        expect(verify(second, checkHttp.mock.calls[1][0])).toBe(true);
        expect(verify(first, checkHttp.mock.calls[1][0])).toBe(false);
    });

    test('cannot be replaced by another user', async () => {
        const owner = await createUser('a@test.dev');
        const other = await createUser('b@test.dev');
        const { id } = (await addWebhook(owner)).body;

        expect((await api(other, 'post', `${channels}/${id}/signing-secret`)).status).toBe(404);
    });
});

describe('change history', () => {
    test('records changes without secrets or destinations, per user', async () => {
        const user = await createUser('a@test.dev');
        const other = await createUser('b@test.dev');
        const { id, signing_secret: secret } = (await addWebhook(user)).body;
        await api(user, 'patch', `${channels}/${id}`, { is_active: false });
        await api(user, 'delete', `${channels}/${id}`);

        const changes = await history(user);

        expect(changes.map((change) => change.action))
            .toEqual(['Channel deleted', 'Channel updated', 'Channel added']);
        expect(changes[1].detail).toBe('Hook: paused');
        expect(JSON.stringify(changes)).not.toContain(secret);
        expect(JSON.stringify(changes)).not.toContain('example.com');
        expect(await history(other)).toEqual([]);
    });

    test('keeps only the newest 200 entries', async () => {
        const user = await createUser();
        for (let i = 0; i < 202; i += 1) await recordChange(user.id, 'Change', String(i));

        const { rows } = await pool.query(
            'SELECT COUNT(*)::int AS n, MIN(detail::int) AS oldest FROM config_changes'
        );
        expect(rows[0]).toEqual({ n: 200, oldest: 2 });
    });
});
