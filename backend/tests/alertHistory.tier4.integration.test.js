jest.mock('../src/services/notification.service', () => ({
    ...jest.requireActual('../src/services/notification.service'),
    notifyUser: jest.fn().mockResolvedValue([])
}));

// Every kind of alert is raised by the service that raises it in production,
// then read back through the history API.
const { pool, resetDb, createUser, request, app, authHeader } = require('./helpers');
const HISTORY_FILTERS = require('../../shared/alertHistoryFilters.json');
const { evaluateAlerts } = require('../src/services/alert.service');
const { checkNoData } = require('../src/services/alertNoData.service');
const { checkHostStatus } = require('../src/services/hostStatus.service');
const { evaluateApmRules, resetServiceColumnCache } = require('../src/services/apmAlerting.service');
const { evaluateWatchedProcesses } = require('../src/services/processAlerting.service');
const { cleanupAlerts } = require('../src/services/alertRetention.service');

beforeEach(async () => {
    await resetDb();
    resetServiceColumnCache();
});

afterAll(async () => {
    await pool.end();
});

let counter = 0;

async function setup() {
    const user = await createUser();
    counter += 1;

    const host = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name: `t4-${counter}-${Date.now()}` });

    expect(host.status).toBe(201);

    // Only the rules a test creates are active.
    await pool.query('UPDATE alert_rules SET is_active = false WHERE user_id = $1', [user.id]);

    return { user, hostId: host.body.id };
}

const get = (user, path) =>
    request(app).get(`/api/alerts/${path}`).set(authHeader(user.token));

const post = (user, path, body) =>
    request(app).post(`/api/${path}`).set(authHeader(user.token)).send(body);

const history = async (user, query = '') => {
    const response = await get(user, `history${query}`);

    expect(response.status).toBe(200);
    return response.body;
};

const createRule = async (user, rule) => {
    const response = await post(user, 'alert-rules', rule);

    expect(response.status).toBe(201);
    return response.body;
};

// Moves every alert of a host, and its events, past the retention period.
const age = (hostId, days = 100) =>
    pool.query(
        `UPDATE alerts
         SET timestamp = NOW() - make_interval(days => $2),
             resolved_at = CASE WHEN resolved_at IS NOT NULL
                 THEN NOW() - make_interval(days => $2) END
         WHERE host_id = $1`,
        [hostId, days]
    );

const cleanup = () => cleanupAlerts({ alertRetentionDays: 90, outboxRetentionDays: 0 });

const goOffline = async (hostId) => {
    await pool.query(
        "UPDATE hosts SET last_seen_at = NOW() - INTERVAL '10 minutes' WHERE id = $1",
        [hostId]
    );
    await checkHostStatus();
};

const comeBack = async (hostId) => {
    await pool.query('UPDATE hosts SET last_seen_at = NOW() WHERE id = $1', [hostId]);
    await checkHostStatus();
};

async function raiseNoData({ user, hostId }) {
    await createRule(user, {
        metric_name: 'cpu_usage', operator: '>', threshold: 80, no_data_minutes: 5
    });
    await pool.query(
        `INSERT INTO metric_observations
            (host_id, sample_id, metric_name, value, collected_at)
         VALUES ($1, gen_random_uuid(), 'cpu_usage', 10, NOW() - INTERVAL '30 minutes')`,
        [hostId]
    );
    await pool.query('UPDATE hosts SET last_seen_at = NOW() WHERE id = $1', [hostId]);
    await checkNoData();
}

async function raiseApm({ user, hostId }) {
    await createRule(user, {
        metric_name: 'apm_p95_ms', operator: '>', threshold: 500, duration: 1,
        window_minutes: 5, min_requests: 20, host_id: hostId
    });

    const now = new Date();

    await pool.query(
        `INSERT INTO traces (host_id, method, route, status_code, duration_ms, timestamp)
         SELECT $1, 'GET', '/api/orders', 200, 900,
                $2::timestamptz - INTERVAL '90 seconds' + (g * INTERVAL '1 second') * 0.5
         FROM generate_series(1, 30) g`,
        [hostId, now]
    );
    await evaluateApmRules(now);
}

async function raiseProcess({ user, hostId }) {
    const created = await post(user, 'process-rules', {
        host_id: hostId, process_name: 'node', metric_name: 'cpu',
        operator: '>', threshold: 80, duration: 1
    });

    expect(created.status).toBe(201);
    await evaluateWatchedProcesses(hostId, [
        { pid: 42, name: 'node', cpu: 97, memory_mb: 100, started_at: new Date().toISOString() }
    ]);
}

describe('filter values shared with the frontend', () => {
    const cases = Object.entries(HISTORY_FILTERS)
        .flatMap(([name, values]) => values.map((value) => [name, value]));

    const queryFor = (name, value) => {
        const params = new URLSearchParams({ [name]: value });

        if (name === 'range' && value === 'custom') {
            params.set('from', '2026-01-01T00:00:00Z');
            params.set('to', '2026-02-01T00:00:00Z');
        }

        return params.toString();
    };

    test.each(cases)('the list accepts %s=%s', async (name, value) => {
        const { user } = await setup();

        expect((await get(user, `history?${queryFor(name, value)}`)).status).toBe(200);
    });

    test.each(Object.keys(HISTORY_FILTERS))('an unknown %s is refused', async (name) => {
        const { user } = await setup();

        expect((await get(user, `history?${name}=nonsense`)).status).toBe(400);
    });
});

describe('every kind of alert in the history', () => {
    test('a silent metric is listed as no_data', async () => {
        const context = await setup();
        await raiseNoData(context);

        const body = await history(context.user, '?kind=no_data');

        expect(body.alerts).toHaveLength(1);
        expect(body.alerts[0]).toMatchObject({
            kind: 'no_data', metric_name: 'cpu_usage', status: 'active'
        });
        expect((await history(context.user, '?kind=threshold')).total).toBe(0);
    });

    test('an outage is one alert, resolved by the recovery', async () => {
        const { user, hostId } = await setup();

        await goOffline(hostId);

        let body = await history(user, '?kind=host_offline');
        expect(body.alerts).toHaveLength(1);
        expect(body.alerts[0]).toMatchObject({ severity: 'Critical', status: 'active' });

        await comeBack(hostId);

        body = await history(user);
        expect(body.total).toBe(1);
        expect(body.alerts[0]).toMatchObject({
            metric_name: 'host_offline', status: 'resolved'
        });
        expect(body.counts).toMatchObject({ total: 1, active: 0, resolved: 1, info: 0 });

        const timeline = await get(user, `${body.alerts[0].id}/events`);
        expect(timeline.body.events.map((event) => event.type)).toEqual(['trigger', 'resolve']);
    });

    test('an APM alert carries its route', async () => {
        const context = await setup();
        await raiseApm(context);

        const body = await history(context.user, '?kind=apm');

        expect(body.alerts).toHaveLength(1);
        expect(body.alerts[0]).toMatchObject({ metric_name: 'apm_p95_ms', status: 'active' });
        expect(body.alerts[0].rule_id).toEqual(expect.any(Number));
    });

    test('a process alert carries the process and PID', async () => {
        const context = await setup();
        await raiseProcess(context);

        const body = await history(context.user, '?kind=process');

        expect(body.alerts).toHaveLength(1);
        expect(body.alerts[0]).toMatchObject({
            metric_name: 'process_cpu', process_name: 'node'
        });
        // BIGINT comes back from the driver as a string.
        expect(Number(body.alerts[0].process_pid)).toBe(42);
    });

    test('an escalation keeps one alert, clears the acknowledgement and records the time', async () => {
        const { user, hostId } = await setup();
        await createRule(user, {
            metric_name: 'cpu_usage', operator: '>', threshold: 80,
            critical_threshold: 95, duration: 1
        });

        await evaluateAlerts({ host_id: hostId, cpu_usage: 85 });
        const [warning] = (await history(user)).alerts;
        await post(user, `alerts/${warning.id}/acknowledge`);
        await evaluateAlerts({ host_id: hostId, cpu_usage: 97 });

        const body = await history(user);
        expect(body.total).toBe(1);
        expect(body.alerts[0]).toMatchObject({
            id: warning.id, severity: 'Critical', acknowledged_at: null
        });
        expect(body.alerts[0].escalated_at).toEqual(expect.any(String));

        const timeline = await get(user, `${warning.id}/events`);
        expect(timeline.body.events.map((event) => event.type))
            .toEqual(['trigger', 'acknowledge', 'escalate']);
    });
});

describe('retention and the history', () => {
    test('keeps an old outage while the host is still offline', async () => {
        const { user, hostId } = await setup();
        await goOffline(hostId);
        const [outage] = (await history(user)).alerts;
        await age(hostId);

        await cleanup();
        // Would raise a second alert if the first one had been removed.
        await checkHostStatus();

        const body = await history(user);
        expect(body.total).toBe(1);
        expect(body.alerts[0]).toMatchObject({ id: outage.id, status: 'active' });
    });

    test('removes a finished outage together with its timeline', async () => {
        const { user, hostId } = await setup();
        await goOffline(hostId);
        await comeBack(hostId);
        await age(hostId);

        await cleanup();

        expect((await history(user)).total).toBe(0);
        const events = await pool.query(
            'SELECT COUNT(*)::int AS n FROM alert_events WHERE host_id = $1', [hostId]
        );
        expect(events.rows[0].n).toBe(0);
    });

    test.each([
        ['no_data', raiseNoData],
        ['apm', raiseApm],
        ['process', raiseProcess]
    ])('keeps an old %s alert that is still open', async (kind, raise) => {
        const context = await setup();
        await raise(context);
        await age(context.hostId);

        await cleanup();

        expect((await history(context.user, `?kind=${kind}`)).total).toBe(1);
    });
});
