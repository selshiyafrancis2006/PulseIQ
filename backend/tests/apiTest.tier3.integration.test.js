jest.mock('../src/services/httpCheck.service', () => ({
    checkHttp: jest.fn()
}));
jest.mock('../src/services/notification.service', () => ({
    ...jest.requireActual('../src/services/notification.service'),
    notifyUser: jest.fn()
}));

const { checkHttp } = require('../src/services/httpCheck.service');
const { notifyUser } = require('../src/services/notification.service');
const { runDueApiTests, claimDueTests } = require('../src/services/apiTestScheduler.service');
const { acquireRunLock } = require('../src/services/apiTestExecution.service');
const lockDb = require('../src/config/apiTestLockDb');
const { app, pool, request, resetDb, createUser, authHeader } = require('./helpers');

let owner;
let other;

const steps = [{ method: 'GET', url: 'https://example.com/health' }];

const api = (method, path, user = owner) =>
    request(app)[method](`/api/api-tests${path}`).set(authHeader(user.token));

async function createScheduled(extra = {}) {
    const created = await api('post', '').send({
        name: 'Scheduled',
        steps,
        schedule_enabled: true,
        interval_seconds: 60,
        ...extra
    });

    expect(created.status).toBe(201);
    return created.body;
}

// Makes the test due again and runs the scheduler once.
async function tick(id, statusCode) {
    checkHttp.mockResolvedValueOnce({ statusCode, body: '' });
    await pool.query('UPDATE api_tests SET next_run_at = NOW() WHERE id = $1', [id]);
    await runDueApiTests();
}

const sentTypes = () => notifyUser.mock.calls.map(call => call[1].type);

const muteAccount = () => pool.query(
    `INSERT INTO maintenance_windows (user_id, monitor_id, starts_at, ends_at)
     VALUES ($1, NULL, NOW() - INTERVAL '1 hour', NOW() + INTERVAL '1 hour')`,
    [owner.id]
);

beforeAll(async () => {
    await resetDb();
    owner = await createUser();
    other = await createUser();
});

afterAll(async () => {
    await Promise.all([pool.end(), lockDb.end()]);
});

beforeEach(async () => {
    jest.resetAllMocks();
    notifyUser.mockResolvedValue([{ channel_id: 1, ok: true }]);
    await pool.query('DELETE FROM api_tests');
    await pool.query('DELETE FROM maintenance_windows');
});

describe('API test run lock pool isolation', () => {
    test('keeps the main database pool available with ten locks held', async () => {
        const releases = await Promise.all(
            Array.from({ length: 10 }, (_, index) =>
                acquireRunLock(900000 + index)
            )
        );

        try {
            expect(releases.every(Boolean)).toBe(true);
            const result = await pool.query('SELECT 1 AS alive');
            expect(result.rows[0].alive).toBe(1);
        } finally {
            await Promise.all(
                releases.filter(Boolean).map(release => release())
            );
        }
    });
});

describe('API tests Tier 3: scheduling', () => {
    test('runs a due test once and moves its next run forward', async () => {
        const test_ = await createScheduled();
        checkHttp.mockResolvedValue({ statusCode: 200, body: '' });

        expect(await runDueApiTests()).toBe(1);
        expect(await runDueApiTests()).toBe(0);

        const history = await api('get', `/${test_.id}/runs`);
        expect(history.body.runs).toHaveLength(1);
        expect(history.body.runs[0].trigger_type).toBe('schedule');

        const saved = await api('get', `/${test_.id}`);
        expect(new Date(saved.body.next_run_at).getTime()).toBeGreaterThan(Date.now() + 30_000);
    });

    test('does not run a test whose schedule is off', async () => {
        const created = await createScheduled({ schedule_enabled: false });

        expect(created.next_run_at).toBeNull();
        expect(await runDueApiTests()).toBe(0);
        expect(checkHttp).not.toHaveBeenCalled();
    });

    test('two schedulers never claim the same due run', async () => {
        await createScheduled();

        const claims = await Promise.all([claimDueTests(3), claimDueTests(3)]);

        expect(claims[0].length + claims[1].length).toBe(1);
    });

    test('skips a test that is already running', async () => {
        const created = await createScheduled();
        const release = await acquireRunLock(created.id);

        try {
            await runDueApiTests();
            expect(checkHttp).not.toHaveBeenCalled();
        } finally {
            await release();
        }
    });

    test('records a failed run when the stored definition cannot run', async () => {
        const created = await createScheduled();
        await pool.query(
            `UPDATE api_tests SET steps = '[{"method":"GET","url":"https://example.com","oops":1}]'
             WHERE id = $1`,
            [created.id]
        );

        await runDueApiTests();

        const history = await api('get', `/${created.id}/runs`);
        expect(history.body.runs[0].status).toBe('failed');
        expect(history.body.runs[0].results[0].error).toMatch(/unknown field/);
        expect(sentTypes()).toEqual(['API_TEST_FAILED']);
    });

    test.each([
        [{ interval_seconds: 30 }],
        [{ interval_seconds: 90.5 }],
        [{ schedule_enabled: 'yes' }],
        [{ failure_threshold: 0 }],
        [{ notify_enabled: 1 }]
    ])('rejects the schedule setting %j', async setting => {
        const response = await api('post', '').send({ name: 'x', steps, ...setting });

        expect(response.status).toBe(400);
    });

    test('can be switched on and off without sending the steps again', async () => {
        const created = await createScheduled({ schedule_enabled: false });

        const on = await api('patch', `/${created.id}`).send({ schedule_enabled: true });
        expect(on.body.schedule_enabled).toBe(true);
        expect(on.body.next_run_at).not.toBeNull();

        const off = await api('patch', `/${created.id}`).send({ schedule_enabled: false });
        expect(off.body.next_run_at).toBeNull();
        expect(off.body.is_failing).toBe(false);
    });
});

describe('API tests Tier 3: notifications', () => {
    test('sends one failure and one recovery message', async () => {
        const { id } = await createScheduled();

        for (const status of [200, 500, 500, 200, 200]) {
            await tick(id, status);
        }

        expect(sentTypes()).toEqual(['API_TEST_FAILED', 'API_TEST_RECOVERED']);
        expect(notifyUser.mock.calls[0][0]).toBe(owner.id);
        expect(notifyUser.mock.calls[0][1].message).toBe('Status: expected 2xx, got 500');
    });

    test('waits for the failure threshold', async () => {
        const { id } = await createScheduled({ failure_threshold: 3 });

        await tick(id, 500);
        await tick(id, 500);
        expect(notifyUser).not.toHaveBeenCalled();

        await tick(id, 500);
        expect(sentTypes()).toEqual(['API_TEST_FAILED']);
    });

    test('stays quiet during maintenance, then reports a continuing failure', async () => {
        const { id } = await createScheduled();
        await muteAccount();

        await tick(id, 500);
        expect(notifyUser).not.toHaveBeenCalled();

        await pool.query('DELETE FROM maintenance_windows');
        await tick(id, 500);
        expect(sentTypes()).toEqual(['API_TEST_FAILED']);
    });

    test('says nothing about an outage that began and ended in maintenance', async () => {
        const { id } = await createScheduled();
        await muteAccount();
        await tick(id, 500);
        await tick(id, 200);
        await pool.query('DELETE FROM maintenance_windows');
        await tick(id, 200);

        expect(notifyUser).not.toHaveBeenCalled();
    });

    test('retries a message that no channel accepted', async () => {
        const { id } = await createScheduled();
        notifyUser.mockResolvedValueOnce([{ channel_id: 1, ok: false }]);

        await tick(id, 500);
        await tick(id, 500);
        await tick(id, 500);

        expect(notifyUser).toHaveBeenCalledTimes(2);
    });

    test('respects the per-test notification switch', async () => {
        const { id } = await createScheduled({ notify_enabled: false });

        await tick(id, 500);

        expect(notifyUser).not.toHaveBeenCalled();
    });

    test('manual runs never notify', async () => {
        const { id } = await createScheduled({ schedule_enabled: false });
        checkHttp.mockResolvedValueOnce({ statusCode: 500, body: '' });

        await api('post', `/${id}/run`);

        expect(notifyUser).not.toHaveBeenCalled();
    });
});

describe('API tests Tier 3: trends', () => {
    test('reports pass rate and duration, even after history is trimmed', async () => {
        const { id } = await createScheduled();
        await tick(id, 200);
        await tick(id, 200);
        await tick(id, 500);
        await pool.query('DELETE FROM api_test_runs');

        for (const range of ['24h', '7d', '30d']) {
            const trend = await api('get', `/${id}/trends?range=${range}`);

            expect(trend.status).toBe(200);
            expect(trend.body.total_runs).toBe(3);
            expect(trend.body.pass_rate).toBe(66.7);
            expect(trend.body.avg_duration_ms).toEqual(expect.any(Number));
            expect(trend.body.points.length).toBeGreaterThanOrEqual(1);
        }
    });

    test('is empty for a test that never ran', async () => {
        const { id } = await createScheduled();

        const trend = await api('get', `/${id}/trends`);

        expect(trend.body).toMatchObject({ total_runs: 0, pass_rate: null, points: [] });
    });

    test('rejects bad ranges and other users', async () => {
        const { id } = await createScheduled();

        expect((await api('get', `/${id}/trends?range=1y`)).status).toBe(400);
        expect((await api('get', `/${id}/trends?range=toString`)).status).toBe(400);
        expect((await api('get', `/${id}/trends`, other)).status).toBe(404);
    });
});
