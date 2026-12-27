const { resetDb, createUser, authHeader, request, app, pool } = require('./helpers');
const loggerMiddleware = require('../src/middleware/logger.middleware');
const { cleanupLogs, retentionDays } = require('../src/services/logRetention.service');
const { redactUrl, cleanUrl, isRoutineRequest } = require('../src/utils/logSanitize');

async function insertLog(userId, fields = {}) {
    const row = {
        level: 'INFO',
        service: 'PulseIQ Backend',
        source: 'Express',
        endpoint: '/api/thing',
        message: 'hello',
        created_at: new Date().toISOString(),
        ...fields
    };
    const result = await pool.query(
        `INSERT INTO logs (level, service, source, endpoint, message, created_at, user_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [row.level, row.service, row.source, row.endpoint, row.message, row.created_at, userId]
    );

    return result.rows[0].id;
}

const ago = (ms) => new Date(Date.now() - ms).toISOString();
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

describe('logs', () => {
    let user;

    const get = (query = '', who = user) =>
        request(app).get(`/api/logs${query}`).set(authHeader(who.token));

    beforeEach(async () => {
        await resetDb();
        user = await createUser();
    });

    afterAll(async () => {
        await pool.end();
    });

    test('returns only the signed-in user logs', async () => {
        const other = await createUser();
        await insertLog(user.id, { message: 'mine' });
        await insertLog(other.id, { message: 'theirs' });

        const res = await get();

        expect(res.status).toBe(200);
        expect(res.body.logs.map((log) => log.message)).toEqual(['mine']);
        expect((await get('/count')).body).toEqual({ count: 1 });
    });

    test('filters by time range, level, service, source and search', async () => {
        await insertLog(user.id, { message: 'old', created_at: ago(30 * MINUTE) });
        await insertLog(user.id, {
            message: 'boom', level: 'ERROR', service: 'Billing', source: 'worker'
        });
        await insertLog(user.id, { message: 'fine', endpoint: '/api/checkout' });

        const messages = async (query) =>
            (await get(query)).body.logs.map((log) => log.message).sort();

        expect(await messages('?range=15m')).toEqual(['boom', 'fine']);
        expect(await messages('?range=1h')).toEqual(['boom', 'fine', 'old']);
        expect(await messages('?level=ERROR')).toEqual(['boom']);
        expect(await messages('?service=bill')).toEqual(['boom']);
        expect(await messages('?source=WORK')).toEqual(['boom']);
        expect(await messages('?search=checkout')).toEqual(['fine']);
        expect((await get('/count?range=15m&level=ERROR')).body).toEqual({ count: 1 });
    });

    test('treats % and _ in a search literally', async () => {
        await insertLog(user.id, { message: '100% done' });
        await insertLog(user.id, { message: '1000 done' });

        const res = await get(`?search=${encodeURIComponent('0%')}`);

        expect(res.body.logs.map((log) => log.message)).toEqual(['100% done']);
    });

    test('pages through rows that differ only in id or microseconds', async () => {
        const second = new Date(Date.now() - MINUTE).toISOString().slice(0, 19);
        const times = [
            `${second}.000001Z`, `${second}.000001Z`, `${second}.000002Z`,
            `${second}.000003Z`, `${second}.000003Z`
        ];
        const ids = [];

        for (const created_at of times) ids.push(await insertLog(user.id, { created_at }));

        const seen = [];
        let cursor = '';

        for (let page = 0; page < 5; page += 1) {
            const res = await get(`?limit=2${cursor && `&cursor=${cursor}`}`);
            seen.push(...res.body.logs.map((log) => log.id));
            cursor = res.body.nextCursor;
            if (!cursor) break;
        }

        expect(seen).toEqual([...ids].reverse());
    });

    test('rejects cursors reused with different filters or ranges', async () => {
        await insertLog(user.id, { message: 'first' });
        await insertLog(user.id, { message: 'second' });
        await insertLog(user.id, { message: 'third' });

        const firstPage = await get('?limit=2');

        expect(firstPage.status).toBe(200);
        expect(firstPage.body.nextCursor).toBeTruthy();

        const cursor = encodeURIComponent(firstPage.body.nextCursor);

        const changedService = await get(`?limit=2&service=Billing&cursor=${cursor}`);
        const changedRange = await get(`?limit=2&range=7d&cursor=${cursor}`);

        expect(changedService.status).toBe(400);
        expect(changedRange.status).toBe(400);
    });
    test('defaults to 100 rows and allows at most 500', async () => {
        await pool.query(
            `INSERT INTO logs (level, message, user_id)
             SELECT 'INFO', 'row', $1 FROM generate_series(1, 501)`,
            [user.id]
        );

        expect((await get()).body.logs).toHaveLength(100);
        expect((await get('?limit=9999')).body.logs).toHaveLength(500);
    });

    test.each([
        '?range=2y', '?level=LOUD', '?limit=0', '?limit=abc', '?cursor=nonsense',
        '?from=yesterday', '?from=2026-02-30T12%3A00%3A00Z', '?search=a&search=b'
    ])('rejects %s', async (query) => {
        expect((await get(query)).status).toBe(400);
    });

    test('retention removes only rows older than the limit', async () => {
        await insertLog(user.id, { message: 'expired', created_at: ago(8 * DAY) });
        await insertLog(null, { message: 'expired too', created_at: ago(9 * DAY) });
        await insertLog(user.id, { message: 'recent', created_at: ago(6 * DAY) });

        expect(await cleanupLogs({ days: 0 })).toEqual({ deleted: 0 });
        expect(await cleanupLogs({ days: 7, batchSize: 1 })).toEqual({ deleted: 2 });
        expect(retentionDays(undefined)).toBe(7);
        expect(retentionDays('-1')).toBe(7);
        expect(retentionDays('30')).toBe(30);
        await expect(cleanupLogs({ days: 7, batchSize: 0 }))
            .rejects.toThrow('batchSize must be a positive integer');
        await expect(cleanupLogs({ days: 7, batchSize: -1 }))
            .rejects.toThrow('batchSize must be a positive integer');
        await expect(cleanupLogs({ days: 1.5 }))
            .rejects.toThrow('days must be a non-negative integer');
    });

    test('shows a failed login in the account that was targeted, and nowhere else', async () => {
        const other = await createUser();
        const previous = process.env.NODE_ENV;
        const attempt = (email) =>
            request(app).post('/api/auth/login').send({ email, password: 'wrong-password' });

        // The request logger is off under NODE_ENV=test.
        process.env.NODE_ENV = 'development';

        try {
            expect((await attempt(user.email)).status).toBe(401);
            expect((await attempt('nobody@test.dev')).status).toBe(401);
        } finally {
            process.env.NODE_ENV = previous;
        }

        // The log is written after the response has gone out.
        const failed = () => pool.query('SELECT user_id FROM logs WHERE status_code = 401');
        for (let i = 0; i < 50 && (await failed()).rows.length < 2; i += 1) {
            await new Promise((resolve) => setTimeout(resolve, 20));
        }

        expect((await failed()).rows.map((row) => row.user_id).sort()).toEqual([user.id, null].sort());
        expect((await get('?search=login')).body.logs).toHaveLength(1);
        expect((await get('?search=login', other)).body.logs).toHaveLength(0);
    });
});

describe('log sanitizing', () => {
    test('redacts secret query values and keeps the rest', () => {
        expect(redactUrl('/a?token=abc&range=1h&api_key=k&to%6Ben=z&flag'))
            .toBe('/a?token=[REDACTED]&range=1h&api_key=[REDACTED]&to%6Ben=[REDACTED]&flag');
    });

    test('truncates long URLs after redacting them', () => {
        const url = cleanUrl(`/a?password=hunter2&x=${'y'.repeat(500)}`);

        expect(url).toHaveLength(200);
        expect(url).not.toContain('hunter2');
    });

    test('skips only routine successful requests', () => {
        const routine = (over) =>
            isRoutineRequest({ method: 'GET', url: '/api/hosts', status: 200, durationMs: 5, ...over });

        expect(routine()).toBe(true);
        expect(routine({ url: '/api/alerts?limit=5' })).toBe(true);
        expect(routine({ status: 500 })).toBe(false);
        expect(routine({ durationMs: 1500 })).toBe(false);
        expect(routine({ method: 'POST' })).toBe(false);
        expect(routine({ url: '/api/hosts-export' })).toBe(false);
        expect(routine({ url: '/api/dashboards' })).toBe(false);
    });

    test('the middleware stores a redacted, truncated request', async () => {
        const previous = process.env.NODE_ENV;
        const query = jest.spyOn(pool, 'query').mockResolvedValue({ rows: [] });
        let finish;

        process.env.NODE_ENV = 'development';

        try {
            await loggerMiddleware(
                {
                    method: 'POST',
                    originalUrl: `/api/things?token=secret123&x=${'y'.repeat(500)}`,
                    ip: '127.0.0.1',
                    user: { id: 1 }
                },
                { statusCode: 500, on: (_event, handler) => { finish = handler; } },
                () => {}
            );
            await finish();

            const values = query.mock.calls[0][1];

            expect(values[4].length).toBeLessThanOrEqual(255);
            expect(values[8]).not.toContain('secret123');
        } finally {
            process.env.NODE_ENV = previous;
            query.mockRestore();
        }
    });
});
