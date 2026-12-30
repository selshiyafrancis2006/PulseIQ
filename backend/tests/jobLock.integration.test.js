const pool = require('../src/config/db');
const jobLockDb = require('../src/config/jobLockDb');
const { runExclusive, tickOf } = require('../src/services/jobLock.service');
const { PostgresRateLimitStore, cleanupRateLimits } = require('../src/middleware/rateLimitStore');

const previous = process.env.SHARED_STATE;

beforeAll(() => {
    process.env.SHARED_STATE = 'true';
});

beforeEach(() => pool.query('TRUNCATE job_leases, rate_limit_hits'));

afterAll(async () => {
    if (previous === undefined) delete process.env.SHARED_STATE;
    else process.env.SHARED_STATE = previous;
    await Promise.all([pool.end(), jobLockDb.end()]);
});

test('a job that is running is not started a second time', async () => {
    let release;
    let runs = 0;
    let started;
    const hasStarted = new Promise((resolve) => { started = resolve; });
    const job = () => {
        runs += 1;
        started();
        return new Promise((resolve) => { release = resolve; });
    };

    const first = runExclusive('slow', job);
    await hasStarted;

    await expect(runExclusive('slow', job)).resolves.toBeNull();

    release('done');
    await expect(first).resolves.toBe('done');
    expect(runs).toBe(1);
});

test('a schedule tick runs once, even after the first run has finished', async () => {
    const job = jest.fn(async () => 'ran');
    const options = { periodMs: 60 * 60 * 1000 };

    await expect(runExclusive('hourly', job, options)).resolves.toBe('ran');
    await expect(runExclusive('hourly', job, options)).resolves.toBeNull();
    expect(job).toHaveBeenCalledTimes(1);
});

test('a failed job releases its lock', async () => {
    await expect(runExclusive('broken', async () => { throw new Error('boom'); }))
        .rejects.toThrow('boom');
    await expect(runExclusive('broken', async () => 'ok')).resolves.toBe('ok');
});

test('a timer firing just early counts as the tick it was meant for', () => {
    expect(tickOf(60000, 119990)).toBe(tickOf(60000, 120010));
    expect(tickOf(60000, 120010)).not.toBe(tickOf(60000, 180010));
});

test('rate limit counts grow, shrink, restart after the window and are cleaned up', async () => {
    const store = new PostgresRateLimitStore('unit');
    store.init({ windowMs: 60000 });

    expect((await store.increment('k')).totalHits).toBe(1);
    expect((await store.increment('k')).totalHits).toBe(2);
    await store.decrement('k');
    expect((await store.increment('k')).totalHits).toBe(2);

    await pool.query("UPDATE rate_limit_hits SET reset_at = NOW() - INTERVAL '1 second'");
    expect((await store.increment('k')).totalHits).toBe(1);

    await pool.query("UPDATE rate_limit_hits SET reset_at = NOW() - INTERVAL '1 second'");
    await expect(cleanupRateLimits()).resolves.toBe(1);
});
