const { resetDb, createUser, authHeader, request, app, pool } = require('./helpers');
const { parseSearch } = require('../src/utils/logQuery');

const MINUTE = 60 * 1000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();

async function insertHost(userId, name) {
    const result = await pool.query(
        'INSERT INTO hosts (user_id, name, api_key_hash) VALUES ($1, $2, $3) RETURNING id',
        [userId, name, `${userId}-${name}`]
    );

    return result.rows[0].id;
}

async function insertLog(userId, fields = {}) {
    const row = {
        level: 'INFO',
        message: 'hello',
        created_at: ago(MINUTE),
        user_id: userId,
        ...fields
    };
    const names = Object.keys(row);

    await pool.query(
        `INSERT INTO logs (${names.join(', ')})
         VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`,
        Object.values(row)
    );
}

describe('log field filters', () => {
    test('splits field filters from free text', () => {
        expect(parseSearch('payment  failed')).toEqual({ fields: [], text: 'payment  failed' });
        expect(parseSearch('status:5xx timeout').fields).toHaveLength(2);
        expect(parseSearch('localhost:5432 refused')).toEqual({
            fields: [], text: 'localhost:5432 refused'
        });
        expect(parseSearch('status_code:')).toEqual({ fields: [], text: '' });
        expect(parseSearch('@user.name:"Ada L"').fields).toEqual([
            { field: 'attribute', path: ['user', 'name'], value: 'Ada L' }
        ]);
    });
});

describe('log search and histogram', () => {
    let user;

    const get = (path, query = {}) =>
        request(app).get(`/api/logs${path}`).query(query).set(authHeader(user.token));
    const messages = async (query) =>
        (await get('', query)).body.logs.map((log) => log.message).sort();

    beforeEach(async () => {
        await resetDb();
        user = await createUser();
    });

    afterAll(async () => {
        await pool.end();
    });

    test('filters by columns and attributes', async () => {
        await insertLog(user.id, {
            message: 'bad', status_code: 500, method: 'POST', response_time_ms: 900,
            attributes: JSON.stringify({ order_id: 42, user: { id: 'u1' } })
        });
        await insertLog(user.id, { message: 'missing', status_code: 404, method: 'GET' });

        expect(await messages({ search: 'status_code:500' })).toEqual(['bad']);
        expect(await messages({ search: 'status:>=400' })).toEqual(['bad', 'missing']);
        expect(await messages({ search: 'status:4xx' })).toEqual(['missing']);
        expect(await messages({ search: 'duration:>500 method:post' })).toEqual(['bad']);
        expect(await messages({ search: '@order_id:42 @user.id:u1' })).toEqual(['bad']);
        expect(await messages({ search: 'status:>=400 miss' })).toEqual(['missing']);
        expect((await get('/count', { search: 'status_code:404' })).body).toEqual({ count: 1 });
    });

    test('filters by host and never reaches another user', async () => {
        const other = await createUser();
        const mine = await insertHost(user.id, 'web-1');
        const theirs = await insertHost(other.id, 'web-2');

        await insertLog(user.id, { message: 'mine', host_id: mine });
        await insertLog(user.id, { message: 'no host' });
        await insertLog(other.id, { message: 'theirs', host_id: theirs });

        expect(await messages({ host: mine })).toEqual(['mine']);
        expect(await messages({ search: 'host:web' })).toEqual(['mine']);
        expect(await messages({ host: theirs })).toEqual([]);
    });

    test('rejects invalid values', async () => {
        for (const query of [
            { search: 'status_code:abc' },
            { search: 'level:loud' },
            { search: '@a..b:1' },
            { host: 'x' },
            { host: '99999999999' },
            { from: '2026-01-02T00:00:00Z', to: '2026-01-01T00:00:00Z' }
        ]) {
            expect((await get('', query)).status).toBe(400);
        }
    });

    test('counts per level in equal buckets, empty ones included', async () => {
        const from = '2026-01-01T00:00:00.000Z';
        const to = '2026-01-01T00:59:59.999Z';

        for (const [level, time] of [
            ['ERROR', '00:00:10'], ['ERROR', '00:00:50'], ['INFO', '00:30:00'], ['WARN', '02:00:00']
        ]) {
            await insertLog(user.id, { level, created_at: `2026-01-01T${time}Z` });
        }

        const { body } = await get('/histogram', { from, to });

        expect(body.stepSeconds).toBe(60);
        expect(body.buckets).toHaveLength(60);
        expect(body.buckets[0]).toEqual({ start: from, ERROR: 2, WARN: 0, INFO: 0, DEBUG: 0 });
        expect(body.buckets[30].INFO).toBe(1);
        expect(body.buckets.reduce((sum, b) => sum + b.WARN, 0)).toBe(0);

        const errors = await get('/histogram', { from, to, level: 'ERROR' });

        expect(errors.body.buckets[30].INFO).toBe(0);
    });

    test('keeps a relative range to at most 61 buckets', async () => {
        for (const range of ['5m', '15m', '1h', '24h', '7d']) {
            const { body } = await get('/histogram', { range });

            expect(body.buckets.length).toBeLessThanOrEqual(61);
        }
    });
});
