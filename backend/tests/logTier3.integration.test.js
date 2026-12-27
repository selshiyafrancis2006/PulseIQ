const WebSocket = require('ws');
const { resetDb, createUser, authHeader, request, app, pool } = require('./helpers');
const { server } = require('../src/app');
const { notifyLogs } = require('../src/services/websocket.service');
const { evaluateLogAlerts } = require('../src/services/logAlert.service');

const MINUTE = 60 * 1000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function insertLog(userId, fields = {}) {
    const row = {
        level: 'ERROR', message: 'boom', created_at: ago(1000), user_id: userId, ...fields
    };
    const names = Object.keys(row);

    await pool.query(
        `INSERT INTO logs (${names.join(', ')})
         VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`,
        Object.values(row)
    );
}

const outbox = async () => (await pool.query(
    `SELECT event->>'type' AS type, status FROM alert_notification_outbox
     WHERE group_key LIKE 'log-alert:%' ORDER BY id`
)).rows;

let user;
let other;

const get = (path, query = {}, who = user) =>
    request(app).get(`/api/logs${path}`).query(query).set(authHeader(who.token));
const createRule = (body, who = user) =>
    request(app).post('/api/logs/alerts').set(authHeader(who.token)).send({
        name: 'errors', threshold: 2, window_minutes: 5, filters: { level: 'ERROR' }, ...body
    });

beforeEach(async () => {
    await resetDb();
    user = await createUser();
    other = await createUser();
});

afterAll(async () => {
    await pool.end();
});

describe('log alerts', () => {
    test('notifies once when over the limit and once on recovery', async () => {
        await createRule().expect(201);
        await insertLog(user.id);
        await insertLog(user.id);
        await insertLog(other.id);
        await evaluateLogAlerts();
        expect(await outbox()).toEqual([]);

        await insertLog(user.id);
        await evaluateLogAlerts();
        await evaluateLogAlerts();
        expect((await outbox()).map((row) => row.type)).toEqual(['LOG_ALERT']);

        await evaluateLogAlerts(Date.now() + 10 * MINUTE);
        expect((await outbox()).map((row) => row.type))
            .toEqual(['LOG_ALERT', 'LOG_RECOVERED']);
    });

    test('is held back by a maintenance window and sent after it', async () => {
        await createRule({ threshold: 0 }).expect(201);
        await insertLog(user.id);
        await pool.query(
            `INSERT INTO maintenance_windows (user_id, reason, starts_at, ends_at)
             VALUES ($1, 'deploy', NOW() - INTERVAL '1 minute', NOW() + INTERVAL '1 hour')`,
            [user.id]
        );
        await evaluateLogAlerts();
        await evaluateLogAlerts();
        expect((await outbox()).map((row) => row.status)).toEqual(['suppressed']);

        await pool.query('DELETE FROM maintenance_windows');
        await evaluateLogAlerts();
        expect(await outbox()).toHaveLength(2);
    });

    test('validates rules and keeps them private', async () => {
        await createRule({ window_minutes: 0 }).expect(400);
        await createRule({ threshold: 1.5 }).expect(400);
        await createRule({ filters: { from: 'x' } }).expect(400);
        await createRule({ filters: { search: 'status:abc' } }).expect(400);

        const { body } = await createRule().expect(201);

        expect((await get('/alerts', {}, other)).body).toEqual([]);
        await request(app).delete(`/api/logs/alerts/${body.id}`)
            .set(authHeader(other.token)).expect(404);
        await request(app).delete(`/api/logs/alerts/${body.id}`)
            .set(authHeader(user.token)).expect(204);
    });
});

describe('patterns, search and export', () => {
    test('groups similar errors and filters by the group', async () => {
        await insertLog(user.id, { message: 'order 17 failed for "ada"' });
        await insertLog(user.id, { message: 'order 99 failed for "bob"' });
        await insertLog(user.id, { message: 'disk full' });
        await insertLog(user.id, { level: 'INFO', message: 'order 1 failed for "x"' });
        await insertLog(other.id, { message: 'order 5 failed for "eve"' });

        const { body } = await get('/patterns');

        expect(body.patterns.map((p) => [p.pattern, p.count])).toEqual([
            ['order <n> failed for "<str>"', 2], ['disk full', 1]
        ]);

        const list = await get('', { level: 'ERROR', search: `pattern:${body.patterns[0].id}` });

        expect(list.body.logs).toHaveLength(2);
    });

    test('keeps substring search and typed attribute matching', async () => {
        await insertLog(user.id, {
            message: 'PaymentTimeout', endpoint: '/api/pay',
            attributes: JSON.stringify({ n: 42, s: '42', list: ['a'], ok: true })
        });

        for (const search of ['menttime', '/api/pa', '@n:42', '@s:42', '@ok:true', '@list.0:a']) {
            expect((await get('', { search })).body.logs).toHaveLength(1);
        }

        expect((await get('', { search: '@n:43' })).body.logs).toHaveLength(0);
    });

    test('exports only own logs and defuses spreadsheet formulas', async () => {
        await insertLog(user.id, { message: '=HYPERLINK("x")' });
        await insertLog(other.id, { message: 'secret of another user' });

        const csv = await get('/export');

        expect(csv.headers['content-disposition']).toContain('pulseiq-logs.csv');
        expect(csv.text).toContain(`"'=HYPERLINK(""x"")"`);
        expect(csv.text).not.toContain('another user');

        const json = await get('/export', { format: 'json' });

        expect(JSON.parse(json.text)).toHaveLength(1);
        await get('/export', { format: 'xml' }).expect(400);
    });

    test('requires a signed-in user', async () => {
        for (const path of ['', '/count', '/histogram', '/patterns', '/export', '/alerts']) {
            await request(app).get(`/api/logs${path}`).expect(401);
        }
    });
});

describe('live tail socket', () => {
    let port;

    beforeAll((done) => {
        server.listen(0, () => {
            port = server.address().port;
            done();
        });
    });

    afterAll((done) => {
        server.close(done);
    });

    const connect = (token) => new Promise((resolve, reject) => {
        const socket = new WebSocket(`ws://127.0.0.1:${port}/?channel=logs&token=${token}`);
        socket.messages = [];
        socket.on('message', (data) => socket.messages.push(JSON.parse(data)));
        socket.on('open', () => resolve(socket));
        socket.on('error', reject);
    });

    test('notifies only the owner of the new logs', async () => {
        const mine = await connect(user.token);
        const theirs = await connect(other.token);

        notifyLogs(user.id);
        await wait(100);

        expect(mine.messages).toEqual([{ type: 'logs' }]);
        expect(theirs.messages).toEqual([]);
        mine.terminate();
        theirs.terminate();
    });

    test('rejects a bad token', async () => {
        const socket = await connect('nonsense');
        const code = await new Promise((resolve) => socket.on('close', resolve));

        expect(code).toBe(4401);
    });
});
