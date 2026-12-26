const {
    app,
    pool,
    request,
    resetDb,
    createUser,
    authHeader
} = require('./helpers');

const { HEALTH_THRESHOLDS } = require('../src/services/apm.service');
const { loadHostHistory } = require('../src/services/serviceHealthHistory.service');
const {
    apmReason,
    bucketStatus
} = require('../src/utils/serviceHealthStatus');

beforeEach(async () => {
    await resetDb();
});

afterAll(async () => {
    await pool.end();
});

describe('rules', () => {
    test('an hour is judged by what was recorded in it', () => {
        expect(bucketStatus(2, 0, false)).toBe('Healthy');
        expect(bucketStatus(1, 1, false)).toBe('Degraded');
        expect(bucketStatus(0, 2, false)).toBe('Down');
        expect(bucketStatus(0, 0, false)).toBe('No data');
        expect(bucketStatus(0, 0, true)).toBe('Maintenance');
    });

    test('the reason names the limit that was crossed', () => {
        expect(apmReason('degraded', { error_rate: 0, p95_duration_ms: 1400 }, HEALTH_THRESHOLDS))
            .toBe('p95 1,400 ms > 1,000 ms');
        expect(apmReason('critical', { error_rate: 25, p95_duration_ms: 100 }, HEALTH_THRESHOLDS))
            .toBe('error rate 25% \u2265 25%');
    });
});

async function setup() {
    const user = await createUser();
    const host = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name: 'web-1' });

    return { user, hostId: host.body.id };
}

async function createMonitor(user) {
    const monitor = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({ name: 'site', url: 'https://example.com' });
    expect(monitor.status).toBe(201);
    return monitor.body.id;
}

async function health(user) {
    const response = await request(app)
        .get('/api/service-health')
        .set(authHeader(user.token));
    expect(response.status).toBe(200);
    return Object.fromEntries(response.body.services.map(s => [s.name, s]));
}

// Timelines run oldest first; "hoursAgo" 0 is the latest bucket.
const hour = (service, hoursAgo) => service.timeline[23 - hoursAgo].status;

test('monitor history gives uptime, gaps and the failure reason', async () => {
    const { user } = await setup();
    const id = await createMonitor(user);

    await pool.query(
        `INSERT INTO monitor_results
             (monitor_id, status, error_message, checked_at, in_maintenance)
         VALUES
             ($1, 'UP', NULL, NOW() - INTERVAL '5 hours 30 minutes', FALSE),
             ($1, 'UP', NULL, NOW() - INTERVAL '3 hours 30 minutes', FALSE),
             ($1, 'DOWN', NULL, NOW() - INTERVAL '3 hours 29 minutes', FALSE),
             ($1, 'DOWN', NULL, NOW() - INTERVAL '2 hours 30 minutes', TRUE),
             ($1, 'DOWN', 'Monitor returned HTTP 503', NOW(), FALSE)`,
        [id]
    );

    const { site } = await health(user);

    expect(site.timeline).toHaveLength(24);
    expect(hour(site, 5)).toBe('Healthy');
    expect(hour(site, 4)).toBe('No data');
    expect(hour(site, 3)).toBe('Degraded');
    expect(hour(site, 2)).toBe('No data');
    expect(hour(site, 0)).toBe('Down');
    expect(site.uptime_percent).toBe(50);
    expect(site.reason).toBe('Monitor returned HTTP 503');
});

test('monitor maintenance checks do not reduce uptime', async () => {
    const { user } = await setup();
    const id = await createMonitor(user);

    await pool.query(
        `INSERT INTO maintenance_windows
             (user_id, monitor_id, starts_at, ends_at)
         SELECT user_id, $1,
                NOW() - INTERVAL '65 minutes',
                NOW() - INTERVAL '55 minutes'
         FROM monitors WHERE id = $1`,
        [id]
    );

    await pool.query(
        `INSERT INTO monitor_results
             (monitor_id, status, checked_at, in_maintenance)
         VALUES
             ($1, 'UP', NOW() - INTERVAL '3 hours', FALSE),
             ($1, 'DOWN', NOW() - INTERVAL '2 hours', FALSE),
             ($1, 'DOWN', NOW() - INTERVAL '60 minutes', TRUE)`,
        [id]
    );

    const { site } = await health(user);

    // Only the two checks outside maintenance count: one UP and one DOWN.
    expect(site.uptime_percent).toBe(50);

    // The maintenance-only hour is not classified as an outage.
    expect(hour(site, 1)).toBe('Maintenance');
});
test('a quiet APM service stays listed as No data with its history', async () => {
    const { user, hostId } = await setup();

    await pool.query(
        `INSERT INTO traces
             (host_id, service_name, method, route, status_code, duration_ms, timestamp)
         VALUES
             ($1, 'billing', 'GET', '/', 200, 1400, NOW() - INTERVAL '3 hours 30 minutes'),
             ($1, 'old', 'GET', '/', 200, 10, NOW() - INTERVAL '3 days')`,
        [hostId]
    );

    const { billing, old } = await health(user);

    expect(billing).toMatchObject({
        status: 'No data',
        reason: 'No requests in the last hour',
        uptime_percent: 100
    });
    expect(hour(billing, 3)).toBe('Degraded');
    expect(hour(billing, 0)).toBe('No data');
    expect(old.status).toBe('No data');
    expect(old.uptime_percent).toBeNull();
});

test('host history counts samples as up and recorded outages as down', async () => {
    const { user, hostId } = await setup();

    await pool.query(
        `INSERT INTO metrics (host_id, timestamp, collected_at)
         SELECT $1, t, t
         FROM generate_series(
             NOW() - INTERVAL '5 hours', NOW() - INTERVAL '4 hours 1 minute',
             INTERVAL '30 seconds') AS t`,
        [hostId]
    );
    await pool.query(
        `INSERT INTO alerts
             (host_id, metric_name, metric_value, average_value, severity,
              timestamp, resolved_at)
         VALUES ($1, 'host_offline', 1, 0, 'Critical',
             NOW() - INTERVAL '4 hours', NOW() - INTERVAL '3 hours')`,
        [hostId]
    );

    const host = (await health(user))['web-1'];

    expect(hour(host, 4)).toBe('Healthy');
    expect(hour(host, 3)).toBe('Down');
    expect(hour(host, 2)).toBe('No data');
    expect(host.uptime_percent).toBeGreaterThan(49);
    expect(host.uptime_percent).toBeLessThan(52);
});

test('host rollup history counts only minutes present in the minute mask', async () => {
    const { user, hostId } = await setup();

    const start = new Date(
        Math.floor(Date.now() / 300000) * 300000 - 600000
    );
    const end = new Date(start.getTime() + 300000);

    await pool.query(
        `INSERT INTO metric_rollups_5m
            (host_id, bucket_start, sample_count, minute_mask)
         VALUES ($1, $2, 60, 4)`,
        [hostId, start]
    );

    const history = await loadHostHistory(user.id, {
        start,
        end,
        count: 1,
        bucketMs: 300000
    });

    expect(history.get(hostId).get(0)).toEqual({
        good: 1,
        total: 1
    });
});

test('legacy host rollups without a minute mask do not invent uptime', async () => {
    const { user, hostId } = await setup();

    const start = new Date(
        Math.floor(Date.now() / 300000) * 300000 - 600000
    );
    const end = new Date(start.getTime() + 300000);

    await pool.query(
        `INSERT INTO metric_rollups_5m
            (host_id, bucket_start, sample_count, minute_mask)
         VALUES ($1, $2, 60, NULL)`,
        [hostId, start]
    );

    const history = await loadHostHistory(user.id, {
        start,
        end,
        count: 1,
        bucketMs: 300000
    });

    expect(history.has(hostId)).toBe(false);
});
test('host rollup history includes covered minutes from a partially overlapping first bucket', async () => {
    const { user, hostId } = await setup();

    const bucketStart = new Date(
        Math.floor(Date.now() / 300000) * 300000 - 600000
    );
    const start = new Date(bucketStart.getTime() + 120000);
    const end = new Date(start.getTime() + 300000);

    await pool.query(
        `INSERT INTO metric_rollups_5m
            (host_id, bucket_start, sample_count, minute_mask)
         VALUES ($1, $2, 60, 28)`,
        [hostId, bucketStart]
    );

    const history = await loadHostHistory(user.id, {
        start,
        end,
        count: 1,
        bucketMs: 300000
    });

    expect(history.get(hostId).get(0)).toEqual({
        good: 3,
        total: 3
    });
});

test('raw samples do not suppress other covered minutes in a host rollup', async () => {
    const { user, hostId } = await setup();

    const start = new Date(
        Math.floor(Date.now() / 300000) * 300000 - 600000
    );
    const end = new Date(start.getTime() + 300000);

    await pool.query(
        `INSERT INTO metric_rollups_5m
            (host_id, bucket_start, sample_count, minute_mask)
         VALUES ($1, $2, 60, 31)`,
        [hostId, start]
    );

    await pool.query(
        `INSERT INTO metrics (host_id, timestamp, collected_at)
         VALUES ($1, $2, $2)`,
        [hostId, new Date(start.getTime() + 60000)]
    );

    const history = await loadHostHistory(user.id, {
        start,
        end,
        count: 1,
        bucketMs: 300000
    });

    expect(history.get(hostId).get(0)).toEqual({
        good: 5,
        total: 5
    });
});
test('maintenance shows in the timeline and is not counted', async () => {
    const { user, hostId } = await setup();

    await pool.query(
        `INSERT INTO traces
             (host_id, service_name, method, route, status_code, duration_ms, timestamp)
         VALUES ($1, 'billing', 'GET', '/', 500, 10, NOW() - INTERVAL '10 minutes')`,
        [hostId]
    );
    await pool.query(
        `INSERT INTO maintenance_windows (user_id, host_id, starts_at, ends_at)
         SELECT user_id, id, NOW() - INTERVAL '2 hours', NOW() + INTERVAL '1 hour'
         FROM hosts WHERE id = $1`,
        [hostId]
    );

    const { billing } = await health(user);

    expect(billing).toMatchObject({
        status: 'Maintenance',
        reason: 'In a maintenance window',
        uptime_percent: null
    });
    expect(billing.maintenance_ends_at).not.toBeNull();
    expect(hour(billing, 0)).toBe('Maintenance');
    expect(hour(billing, 5)).toBe('No data');
});
