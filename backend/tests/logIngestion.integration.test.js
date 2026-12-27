const fs = require('fs');
const path = require('path');
const { resetDb, createUser, authHeader, request, app, pool } = require('./helpers');
const { cleanString, cleanValue } = require('../src/utils/logRedaction');

describe('log ingestion', () => {
    let user;
    let host;

    async function createHost(owner, name = 'web-1') {
        const res = await request(app)
            .post('/api/hosts/register')
            .set(authHeader(owner.token))
            .send({ name });

        const row = await pool.query(
            'SELECT id FROM hosts WHERE user_id = $1 AND name = $2',
            [owner.id, name]
        );

        return { id: row.rows[0].id, key: res.body.api_key };
    }

    const send = (logs, key = host.key) =>
        request(app).post('/api/agent/logs').set('x-api-key', key).send({ logs });

    const stored = async (who = user) =>
        (await request(app).get('/api/logs').set(authHeader(who.token))).body.logs;

    beforeEach(async () => {
        await resetDb();
        user = await createUser();
        host = await createHost(user);
    });

    afterAll(async () => {
        await pool.end();
    });

    test('stores a batch under the host and owner of the API key', async () => {
        const other = await createUser();
        const traceId = 'A'.repeat(32);
        const res = await send([
            {
                message: 'payment failed', level: 'fatal', trace_id: traceId,
                attributes: { order: 7 }, host_id: 9999, user_id: other.id
            },
            { message: 'cache miss', level: 'debug' }
        ]);

        expect(res.status).toBe(202);
        expect(res.body).toMatchObject({ accepted: 2, rejected: 0 });

        const logs = await stored();
        const failed = logs.find((log) => log.message === 'payment failed');

        expect(failed).toMatchObject({
            level: 'ERROR', host: 'web-1', host_id: host.id, service: 'web-1',
            attributes: { order: 7 }, trace_id: traceId.toLowerCase()
        });
        expect(logs.map((log) => log.level).sort()).toEqual(['DEBUG', 'ERROR']);
        expect(await stored(other)).toEqual([]);
    });

    test('ignores a resent event_id', async () => {
        const event = { message: 'once', event_id: '11111111-1111-4111-8111-111111111111' };

        await send([event]);
        const res = await send([event]);

        expect(res.body).toMatchObject({ accepted: 0, duplicates: 1 });
        expect(await stored()).toHaveLength(1);
    });

    test('ignores duplicate event_ids within the same batch', async () => {
        const eventId = '22222222-2222-4222-8222-222222222222';

        const res = await send([
            { message: 'first copy', event_id: eventId },
            { message: 'second copy', event_id: eventId }
        ]);

        expect(res.status).toBe(202);
        expect(res.body).toMatchObject({
            accepted: 1,
            duplicates: 1,
            rejected: 0
        });
        expect(await stored()).toHaveLength(1);
    });
    test('keeps the good events of a mixed batch', async () => {
        const res = await send([
            { message: 'good' },
            { message: '' },
            { message: 'x', level: 'loud' },
            { message: 'x', timestamp: '2001-01-01T00:00:00Z' },
            { message: 'x', trace_id: 'short' }
        ]);

        expect(res.status).toBe(202);
        expect(res.body).toMatchObject({ accepted: 1, rejected: 4 });
    });

    test('limits sizes and removes characters the database rejects', async () => {
        const res = await send([{
            message: `bad\u0000\uD800 ${'m'.repeat(20000)}`,
            attributes: { big: 'a'.repeat(15000) }
        }]);

        expect(res.status).toBe(202);

        const [log] = await stored();

        expect(log.message).toHaveLength(8000);
        expect(log.attributes.truncated).toBe(true);
    });

    test('redacts secrets in the message and attributes', async () => {
        await send([{
            message: 'login password=hunter2 Authorization: Bearer abcdef123456789',
            attributes: { api_key: 'k-123', nested: { note: 'token=zzz' } }
        }]);

        const text = JSON.stringify(await stored());

        for (const secret of ['hunter2', 'abcdef123456789', 'k-123', 'zzz']) {
            expect(text).not.toContain(secret);
        }
    });

    test('rejects bad keys, empty batches and oversized bodies', async () => {
        expect((await send([{ message: 'x' }], 'wrong-key')).status).toBe(401);
        expect((await send([])).status).toBe(400);
        expect((await send(Array(501).fill({ message: 'x' }))).status).toBe(400);
        expect((await send([{ message: 'x'.repeat(1100000) }])).status).toBe(413);
    });

    test('limits the number of batches per host key', async () => {
        const statuses = [];

        for (let i = 0; i < 61; i += 1) statuses.push((await send([{ message: 'x' }])).status);

        expect(statuses.slice(0, 60).every((status) => status === 202)).toBe(true);
        expect(statuses[60]).toBe(429);
    });

    test('deleting a host removes its logs', async () => {
        await send([{ message: 'x' }]);
        await pool.query('DELETE FROM hosts WHERE id = $1', [host.id]);

        expect(await stored()).toEqual([]);
    });
});

describe('log redaction', () => {
    test('the agent and backend copies are identical', () => {
        const read = (file) =>
            fs.readFileSync(path.join(__dirname, file), 'utf8').replace(/\r\n/g, '\n');

        expect(read('../../agent/log-redaction.js')).toBe(read('../src/utils/logRedaction.js'));
    });

    test('handles JSON text and URLs, and leaves ordinary text alone', () => {
        expect(cleanString('{"password":"a b","user":"sam"}'))
            .toBe('{"password":"[REDACTED]","user":"sam"}');
        expect(cleanString('postgres://admin:pw@db/x')).toBe('postgres://[REDACTED]@db/x');
        expect(cleanString('Error: token=abc')).toBe('Error: token=[REDACTED]');
        expect(cleanString('GET /health 200 in 5ms')).toBe('GET /health 200 in 5ms');
        expect(cleanValue({ list: [1n, new Error('secret=abc')] }).list[1].message)
            .toBe('secret=[REDACTED]');
    });

    test('stays fast on long unbroken text', () => {
        const started = Date.now();

        for (const text of ['a'.repeat(16000), 'a.'.repeat(8000), 'eyJ-'.repeat(4000)]) {
            cleanString(text);
        }

        expect(Date.now() - started).toBeLessThan(1000);
    });
});
