jest.mock('../src/services/httpCheck.service', () => ({
    checkHttp: jest.fn()
}));

const express = require('express');
const { checkHttp } = require('../src/services/httpCheck.service');
const lockDb = require('../src/config/apiTestLockDb');
const { createApiTestRunLimiter } = require('../src/middleware/apiTestRateLimit.middleware');
const { cleanupApiTestRuns, MAX_RUNS_PER_TEST } = require('../src/services/apiTestRetention.service');
const {
    app,
    pool,
    request,
    resetDb,
    createUser,
    authHeader
} = require('./helpers');

const steps = (extra = {}) => [{
    name: 'Health',
    method: 'GET',
    url: 'https://example.com/health',
    ...extra
}];

let owner;
let other;

const create = (user, body) =>
    request(app)
        .post('/api/api-tests')
        .set(authHeader(user.token))
        .send(body);

beforeAll(async () => {
    await resetDb();
    owner = await createUser();
    other = await createUser();
});

afterAll(async () => {
    await Promise.all([pool.end(), lockDb.end()]);
});

beforeEach(() => {
    jest.resetAllMocks();
});

describe('API tests Tier 2: secret variables', () => {
    test('are encrypted at rest, masked in responses and used at run time', async () => {
        const created = await create(owner, {
            name: 'With secrets',
            steps: steps({ headers: { Authorization: 'Bearer {{API_TOKEN}}' } }),
            secrets: { API_TOKEN: 'plain-token-123' }
        });

        expect(created.status).toBe(201);
        expect(created.body.secret_names).toEqual(['API_TOKEN']);
        expect(created.body.secrets).toBeUndefined();
        expect(JSON.stringify(created.body)).not.toContain('plain-token-123');
        expect(created.body.warnings).toEqual([]);

        const stored = await pool.query(
            'SELECT secrets FROM api_tests WHERE id = $1',
            [created.body.id]
        );

        expect(stored.rows[0].secrets.API_TOKEN).toMatch(/^enc:v1:/);
        expect(JSON.stringify(stored.rows[0].secrets)).not.toContain('plain-token-123');

        const fetched = await request(app)
            .get(`/api/api-tests/${created.body.id}`)
            .set(authHeader(owner.token));
        const listed = await request(app)
            .get('/api/api-tests')
            .set(authHeader(owner.token));

        expect(JSON.stringify(fetched.body)).not.toContain('plain-token-123');
        expect(JSON.stringify(listed.body)).not.toContain('plain-token-123');

        checkHttp.mockResolvedValueOnce({ statusCode: 200, body: '' });

        const run = await request(app)
            .post(`/api/api-tests/${created.body.id}/run`)
            .set(authHeader(owner.token));

        expect(run.status).toBe(200);
        expect(run.body.status).toBe('passed');
        expect(checkHttp.mock.calls[0][0].headers.Authorization)
            .toBe('Bearer plain-token-123');
        expect(JSON.stringify(run.body)).not.toContain('plain-token-123');
    });

    test('can be replaced and removed, and other secrets stay untouched', async () => {
        const created = await create(owner, {
            name: 'Secret edits',
            steps: steps(),
            secrets: { FIRST: 'one', SECOND: 'two' }
        });

        const before = await pool.query(
            'SELECT secrets FROM api_tests WHERE id = $1',
            [created.body.id]
        );

        const patched = await request(app)
            .patch(`/api/api-tests/${created.body.id}`)
            .set(authHeader(owner.token))
            .send({ secrets: { FIRST: null, THIRD: 'three' } });

        expect(patched.status).toBe(200);
        expect(patched.body.secret_names).toEqual(['SECOND', 'THIRD']);

        const after = await pool.query(
            'SELECT secrets FROM api_tests WHERE id = $1',
            [created.body.id]
        );

        expect(after.rows[0].secrets.SECOND).toBe(before.rows[0].secrets.SECOND);

        // Editing only the name keeps the secrets.
        const renamed = await request(app)
            .patch(`/api/api-tests/${created.body.id}`)
            .set(authHeader(owner.token))
            .send({ name: 'Renamed' });

        expect(renamed.body.secret_names).toEqual(['SECOND', 'THIRD']);
    });

    test('rejects bad names and values and extractions that shadow a secret', async () => {
        const badName = await create(owner, {
            name: 'Bad name',
            steps: steps(),
            secrets: { '1bad': 'x' }
        });
        const badValue = await create(owner, {
            name: 'Bad value',
            steps: steps(),
            secrets: { OK_NAME: '' }
        });
        const notObject = await create(owner, {
            name: 'Not object',
            steps: steps(),
            secrets: ['x']
        });
        const shadow = await create(owner, {
            name: 'Shadow',
            steps: steps({ extract: { TOKEN: 'data.token' } }),
            secrets: { TOKEN: 'x' }
        });

        expect(badName.status).toBe(400);
        expect(badValue.status).toBe(400);
        expect(notObject.status).toBe(400);
        expect(shadow.status).toBe(400);
        expect(shadow.body.error).toMatch(/already a secret variable/);
    });

    test('are bound to their owner: a copied ciphertext does not decrypt', async () => {
        const a = await create(owner, {
            name: 'Owner secret',
            steps: steps(),
            secrets: { TOKEN: 'owner-only' }
        });
        const b = await create(other, { name: 'Other test', steps: steps() });

        const copied = await pool.query(
            'SELECT secrets FROM api_tests WHERE id = $1',
            [a.body.id]
        );

        await pool.query(
            'UPDATE api_tests SET secrets = $1::jsonb WHERE id = $2',
            [JSON.stringify(copied.rows[0].secrets), b.body.id]
        );

        const run = await request(app)
            .post(`/api/api-tests/${b.body.id}/run`)
            .set(authHeader(other.token));

        expect(run.status).toBe(500);
        expect(run.body.error).toMatch(/could not be decrypted/);
        expect(checkHttp).not.toHaveBeenCalled();
    });

    test('warns about literal credentials without echoing them', async () => {
        const created = await create(owner, {
            name: 'Literal credential',
            steps: steps({
                headers: { Authorization: 'Bearer literal-value' },
                body: { password: 'hunter2' }
            })
        });

        expect(created.status).toBe(201);
        expect(created.body.warnings).toHaveLength(2);
        expect(JSON.stringify(created.body.warnings)).not.toContain('literal-value');
        expect(JSON.stringify(created.body.warnings)).not.toContain('hunter2');
    });
});

describe('API tests Tier 2: limits', () => {
    test('blocks a second run of the same test while one is in progress', async () => {
        const created = await create(owner, { name: 'Overlap', steps: steps() });

        let finish;
        checkHttp.mockImplementationOnce(() => new Promise(resolve => {
            finish = () => resolve({ statusCode: 200, body: '' });
        }));

        const first = request(app)
            .post(`/api/api-tests/${created.body.id}/run`)
            .set(authHeader(owner.token))
            .then(res => res);

        // Wait until the first run is really executing.
        for (let i = 0; i < 100 && !finish; i += 1) {
            await new Promise(resolve => setTimeout(resolve, 20));
        }

        const second = await request(app)
            .post(`/api/api-tests/${created.body.id}/run`)
            .set(authHeader(owner.token));

        expect(second.status).toBe(409);
        expect(second.body.error).toMatch(/already running/);

        finish();
        const firstResult = await first;
        expect(firstResult.status).toBe(200);

        // The lock is released afterwards.
        checkHttp.mockResolvedValueOnce({ statusCode: 200, body: '' });
        const third = await request(app)
            .post(`/api/api-tests/${created.body.id}/run`)
            .set(authHeader(owner.token));

        expect(third.status).toBe(200);
    });

    test('caps the number of tests per user', async () => {
        jest.resetModules();
        process.env.API_TEST_MAX_PER_USER = '2';

        let isolated;
        jest.isolateModules(() => {
            jest.doMock('../src/services/httpCheck.service', () => ({
                checkHttp: jest.fn()
            }));
            isolated = require('../src/app').app;
        });

        const user = await createUser();
        const post = name => request(isolated)
            .post('/api/api-tests')
            .set(authHeader(user.token))
            .send({ name, steps: steps() });

        expect((await post('One')).status).toBe(201);
        expect((await post('Two')).status).toBe(201);

        const third = await post('Three');

        expect(third.status).toBe(409);
        expect(third.body.error).toMatch(/at most 2 API tests/);

        delete process.env.API_TEST_MAX_PER_USER;
    });

    test('limits manual runs per user', async () => {
        const limited = express();

        limited.use((req, _res, next) => {
            req.user = { id: Number(req.headers['x-user']) };
            next();
        });
        limited.post('/run', createApiTestRunLimiter(2), (_req, res) => res.json({ ok: true }));

        const run = user => request(limited).post('/run').set('x-user', String(user));

        expect((await run(1)).status).toBe(200);
        expect((await run(1)).status).toBe(200);

        const blocked = await run(1);

        expect(blocked.status).toBe(429);
        expect(blocked.body.error).toMatch(/Too many test runs/);

        // Another user has their own allowance.
        expect((await run(2)).status).toBe(200);
    });

    test('returns 400, not 500, for oversized IDs', async () => {
        for (const id of ['2147483648', '99999999999999', '9007199254740993', '0']) {
            const calls = await Promise.all([
                request(app).get(`/api/api-tests/${id}`).set(authHeader(owner.token)),
                request(app).patch(`/api/api-tests/${id}`).set(authHeader(owner.token)).send({ name: 'x' }),
                request(app).delete(`/api/api-tests/${id}`).set(authHeader(owner.token)),
                request(app).post(`/api/api-tests/${id}/run`).set(authHeader(owner.token)),
                request(app).get(`/api/api-tests/${id}/runs`).set(authHeader(owner.token))
            ]);

            for (const res of calls) {
                expect(res.status).toBe(400);
            }
        }
    });

    test('rejects invalid URLs when saving', async () => {
        const res = await create(owner, {
            name: 'Bad URL',
            steps: [{ method: 'GET', url: 'not a url' }]
        });

        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/valid http or https URL/);
    });
});

describe('API tests Tier 2: history', () => {
    const insertRuns = (testId, userId, count, startedAtSql = 'NOW()') =>
        pool.query(
            `INSERT INTO api_test_runs
                (api_test_id, user_id, status, results, started_at, finished_at, duration_ms)
             SELECT $1, $2, 'passed', '[]'::jsonb, ${startedAtSql}, ${startedAtSql}, 1
             FROM generate_series(1, $3)`,
            [testId, userId, count]
        );

    test('paginates newest first with a cursor', async () => {
        const created = await create(owner, { name: 'Paged', steps: steps() });
        await insertRuns(created.body.id, owner.id, 7);

        const url = `/api/api-tests/${created.body.id}/runs`;
        const page1 = await request(app).get(`${url}?limit=3`).set(authHeader(owner.token));

        expect(page1.status).toBe(200);
        expect(page1.body.runs).toHaveLength(3);
        expect(page1.body.next_cursor).toBe(String(page1.body.runs[2].id));

        const page2 = await request(app)
            .get(`${url}?limit=3&before=${page1.body.next_cursor}`)
            .set(authHeader(owner.token));
        const page3 = await request(app)
            .get(`${url}?limit=3&before=${page2.body.next_cursor}`)
            .set(authHeader(owner.token));

        expect(page2.body.runs).toHaveLength(3);
        expect(page3.body.runs).toHaveLength(1);
        expect(page3.body.next_cursor).toBeNull();

        const ids = [...page1.body.runs, ...page2.body.runs, ...page3.body.runs]
            .map(run => Number(run.id));

        expect(new Set(ids).size).toBe(7);
        expect([...ids].sort((a, b) => b - a)).toEqual(ids);
    });

    test('rejects bad paging parameters', async () => {
        const created = await create(owner, { name: 'Bad paging', steps: steps() });
        const url = `/api/api-tests/${created.body.id}/runs`;

        for (const query of ['limit=0', 'limit=101', 'limit=abc', 'before=abc', 'before=-1']) {
            const res = await request(app).get(`${url}?${query}`).set(authHeader(owner.token));
            expect(res.status).toBe(400);
        }
    });

    test('keeps only the newest runs of a test after each run', async () => {
        const created = await create(owner, { name: 'Trimmed', steps: steps() });
        await insertRuns(created.body.id, owner.id, MAX_RUNS_PER_TEST + 5);

        checkHttp.mockResolvedValueOnce({ statusCode: 200, body: '' });

        const run = await request(app)
            .post(`/api/api-tests/${created.body.id}/run`)
            .set(authHeader(owner.token));

        expect(run.status).toBe(200);

        const count = await pool.query(
            'SELECT COUNT(*)::int AS total FROM api_test_runs WHERE api_test_id = $1',
            [created.body.id]
        );

        expect(count.rows[0].total).toBe(MAX_RUNS_PER_TEST);

        const newest = await pool.query(
            'SELECT MAX(id) AS id FROM api_test_runs WHERE api_test_id = $1',
            [created.body.id]
        );

        expect(String(newest.rows[0].id)).toBe(String(run.body.id));
    });

    test('daily cleanup removes runs past the retention window only', async () => {
        const created = await create(owner, { name: 'Retention', steps: steps() });
        await insertRuns(created.body.id, owner.id, 3, "NOW() - INTERVAL '60 days'");
        await insertRuns(created.body.id, owner.id, 2);

        const summary = await cleanupApiTestRuns();

        expect(summary.expired).toBeGreaterThanOrEqual(3);

        const remaining = await pool.query(
            'SELECT COUNT(*)::int AS total FROM api_test_runs WHERE api_test_id = $1',
            [created.body.id]
        );

        expect(remaining.rows[0].total).toBe(2);
    });
});
