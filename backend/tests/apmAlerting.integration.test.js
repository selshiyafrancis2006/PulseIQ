jest.mock('../src/services/notification.service', () => ({
    ...jest.requireActual('../src/services/notification.service'),
    notifyUser: jest.fn().mockResolvedValue([{ channel_id: 1, ok: true }])
}));

const {
    app,
    pool,
    request,
    resetDb,
    createUser,
    authHeader
} = require('./helpers');

const { notifyUser } = require('../src/services/notification.service');
const {
    evaluateApmRules,
    recomputeApmBaselines,
    detectApmAnomalies,
    resetServiceColumnCache
} = require('../src/services/apmAlerting.service');

const { rollupApm5Minute } = require('../src/services/apmRollup.service');

const MINUTE = 60 * 1000;

beforeEach(async () => {
    await resetDb();
    notifyUser.mockClear();
    resetServiceColumnCache();
});

afterAll(async () => {
    await pool.end();
});

async function createUserWithHost(name = 'apm-host') {
    const user = await createUser();

    const response = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name: `${name}-${Math.random().toString(36).slice(2, 8)}` });

    expect(response.status).toBe(201);

    const owner = await pool.query(
        'SELECT user_id FROM hosts WHERE id = $1',
        [response.body.id]
    );

    // Remove signup-seeded APM rules so tests evaluate only explicit rules.
    await pool.query(
        `DELETE FROM alert_rules
         WHERE user_id = $1
           AND metric_name = ANY($2::text[])`,
        [owner.rows[0].user_id, [
            'apm_p95_ms',
            'apm_error_rate',
            'apm_throughput_drop'
        ]]
    );

    return { ...user, userId: owner.rows[0].user_id, hostId: response.body.id };
}

async function createRule(user, overrides = {}) {
    const rule = {
        metric_name: 'apm_p95_ms',
        operator: '>',
        threshold: 500,
        duration: 1,
        window_minutes: 5,
        min_requests: 20,
        host_id: user.hostId,
        ...overrides
    };

    const response = await request(app)
        .post('/api/alert-rules')
        .set(authHeader(user.token))
        .send(rule);

    expect(response.status).toBe(201);
    return response.body;
}

// Adds `count` requests spread over the minute that ends `minutesAgo`
// before `base`.
async function addTraces(
    hostId,
    base,
    {
        count = 30,
        route = '/api/orders',
        status = 200,
        duration = 100,
        minutesAgo = 1
    } = {}
) {
    await pool.query(
        `INSERT INTO traces
            (host_id, method, route, status_code, duration_ms, timestamp)
         SELECT $1, 'GET', $2, $3, $4,
                $5::timestamptz
                - ($6::int * INTERVAL '1 minute')
                + (g * INTERVAL '1 second') * 0.5
                - INTERVAL '30 seconds'
         FROM generate_series(1, $7::int) g`,
        [hostId, route, status, duration, base, minutesAgo, count]
    );
}

async function loadAlerts(hostId) {
    const result = await pool.query(
        'SELECT * FROM alerts WHERE host_id = $1 ORDER BY id',
        [hostId]
    );

    return result.rows;
}

function sentTypes() {
    return notifyUser.mock.calls.map(([, event]) => event.type);
}

describe('APM alert rule API', () => {
    test('creates, lists and deletes an APM rule', async () => {
        const user = await createUserWithHost();
        const rule = await createRule(user, { route: '/api/orders' });

        expect(rule.metric_name).toBe('apm_p95_ms');
        expect(rule.route).toBe('/api/orders');
        expect(rule.min_requests).toBe(20);

        const list = await request(app)
            .get('/api/alert-rules')
            .set(authHeader(user.token));

        expect(list.body.some((r) => r.id === rule.id)).toBe(true);

        const removed = await request(app)
            .delete(`/api/alert-rules/${rule.id}`)
            .set(authHeader(user.token));

        expect(removed.status).toBe(200);
    });

    test.each([
        [{ metric_name: 'cpu_usage' }],
        [{ threshold: -1 }],
        [{ threshold: 'abc' }],
        [{ operator: '!=' }],
        [{ window_minutes: 0 }],
        [{ duration: 1.5 }],
        [{ min_requests: 0 }],
        [{ metric_name: 'apm_error_rate', threshold: 150 }],
        [{ host_id: 2147483648 }]
    ])('rejects invalid rule %j', async (overrides) => {
        const user = await createUserWithHost();

        const response = await request(app)
            .post('/api/alert-rules')
            .set(authHeader(user.token))
            .send({
                metric_name: 'apm_p95_ms',
                threshold: 500,
                ...overrides
            });

        expect(response.status).toBe(400);
    });

    test('rejects APM rule IDs outside the PostgreSQL INTEGER range', async () => {
        const user = await createUserWithHost();

        const updated = await request(app)
            .put('/api/alert-rules/2147483648')
            .set(authHeader(user.token))
            .send({ threshold: 900 });

        const removed = await request(app)
            .delete('/api/alert-rules/2147483648')
            .set(authHeader(user.token));

        expect(updated.status).toBe(400);
        expect(removed.status).toBe(400);
    });

    test('a throughput drop rule always uses >=', async () => {
        const user = await createUserWithHost();
        const rule = await createRule(user, {
            metric_name: 'apm_throughput_drop',
            operator: '<',
            threshold: 50
        });

        expect(rule.operator).toBe('>=');
    });
});

describe('APM rule evaluation', () => {
    test('fires once when p95 breaches, then stays quiet', async () => {
        const user = await createUserWithHost();
        const rule = await createRule(user);
        const now = new Date();

        await addTraces(user.hostId, now, { duration: 900 });

        const first = await evaluateApmRules(now);
        const second = await evaluateApmRules(now);

        expect(first.fired).toBe(1);
        expect(second.fired).toBe(0);

        const alerts = await loadAlerts(user.hostId);

        expect(alerts).toHaveLength(1);
        expect(alerts[0].metric_name).toBe('apm_p95_ms');
        expect(alerts[0].rule_id).toBe(rule.id);
        expect(alerts[0].metric_value).toBeCloseTo(900);
        expect(sentTypes()).toEqual(['APM_ALERT']);
        expect(notifyUser.mock.calls[0][0]).toBe(user.userId);
    });

    test('does not fire when traffic is below min_requests', async () => {
        const user = await createUserWithHost();
        await createRule(user, { min_requests: 50 });
        const now = new Date();

        await addTraces(user.hostId, now, { count: 10, duration: 5000 });

        const summary = await evaluateApmRules(now);

        expect(summary.insufficientData).toBe(1);
        expect(await loadAlerts(user.hostId)).toHaveLength(0);
        expect(notifyUser).not.toHaveBeenCalled();
    });

    test('fires only after the configured consecutive breaches', async () => {
        const user = await createUserWithHost();
        await createRule(user, { duration: 3 });
        const now = new Date();

        await addTraces(user.hostId, now, { duration: 900 });

        await evaluateApmRules(now);
        await evaluateApmRules(now);
        expect(await loadAlerts(user.hostId)).toHaveLength(0);

        await evaluateApmRules(now);
        expect(await loadAlerts(user.hostId)).toHaveLength(1);
    });

    test('a healthy evaluation resets the breach streak', async () => {
        const user = await createUserWithHost();
        await createRule(user, { duration: 2 });
        const slowAt = new Date();
        const fastAt = new Date(slowAt.getTime() + 10 * MINUTE);

        await addTraces(user.hostId, slowAt, { duration: 900 });
        await addTraces(user.hostId, fastAt, { duration: 50 });

        await evaluateApmRules(slowAt);
        await evaluateApmRules(fastAt);
        await evaluateApmRules(slowAt);

        expect(await loadAlerts(user.hostId)).toHaveLength(0);
    });

    test('sends a recovery notification and resolves the alert', async () => {
        const user = await createUserWithHost();
        await createRule(user);
        const slowAt = new Date();
        const fastAt = new Date(slowAt.getTime() + 10 * MINUTE);

        await addTraces(user.hostId, slowAt, { duration: 900 });
        await addTraces(user.hostId, fastAt, { duration: 50 });

        await evaluateApmRules(slowAt);
        const summary = await evaluateApmRules(fastAt);

        expect(summary.recovered).toBe(1);
        expect(sentTypes()).toEqual(['APM_ALERT', 'APM_RECOVERED']);

        const [alert] = await loadAlerts(user.hostId);
        expect(alert.resolved_at).not.toBeNull();

        // A later breach opens a new alert.
        const slowAgain = new Date(slowAt.getTime() + 20 * MINUTE);
        await addTraces(user.hostId, slowAgain, { duration: 900 });
        await evaluateApmRules(slowAgain);

        expect(await loadAlerts(user.hostId)).toHaveLength(2);
    });

    test('a quiet period does not resolve a firing alert', async () => {
        const user = await createUserWithHost();
        await createRule(user, { min_requests: 20 });
        const slowAt = new Date();
        const quietAt = new Date(slowAt.getTime() + 30 * MINUTE);

        await addTraces(user.hostId, slowAt, { duration: 900 });
        await evaluateApmRules(slowAt);
        await evaluateApmRules(quietAt);

        const [alert] = await loadAlerts(user.hostId);
        expect(alert.resolved_at).toBeNull();
        expect(sentTypes()).toEqual(['APM_ALERT']);
    });

    test('error rate counts 5xx responses only', async () => {
        const user = await createUserWithHost();
        await createRule(user, {
            metric_name: 'apm_error_rate',
            threshold: 10
        });
        const now = new Date();

        await addTraces(user.hostId, now, { count: 20, status: 200 });
        await addTraces(user.hostId, now, { count: 20, status: 404 });
        await evaluateApmRules(now);
        expect(await loadAlerts(user.hostId)).toHaveLength(0);

        await addTraces(user.hostId, now, { count: 10, status: 503 });
        await evaluateApmRules(now);

        const [alert] = await loadAlerts(user.hostId);
        expect(alert.metric_name).toBe('apm_error_rate');
        expect(alert.metric_value).toBeCloseTo(20); // 10 of 50
    });

    test('detects a throughput drop against earlier windows', async () => {
        const user = await createUserWithHost();
        await createRule(user, {
            metric_name: 'apm_throughput_drop',
            threshold: 50,
            min_requests: 20
        });
        const now = new Date();

        // About 30 requests in each of the six earlier windows.
        for (let minutesAgo = 6; minutesAgo <= 34; minutesAgo += 1) {
            await addTraces(user.hostId, now, { count: 6, minutesAgo });
        }

        // Only a trickle in the current window.
        await addTraces(user.hostId, now, { count: 5, minutesAgo: 1 });

        const summary = await evaluateApmRules(now);

        expect(summary.fired).toBe(1);

        const [alert] = await loadAlerts(user.hostId);
        expect(alert.metric_name).toBe('apm_throughput_drop');
        expect(alert.metric_value).toBeGreaterThan(50);
    });

    test('a throughput drop needs a busy enough baseline', async () => {
        const user = await createUserWithHost();
        await createRule(user, {
            metric_name: 'apm_throughput_drop',
            threshold: 50,
            min_requests: 20
        });
        const now = new Date();

        await addTraces(user.hostId, now, { count: 12, minutesAgo: 10 });

        const summary = await evaluateApmRules(now);

        expect(summary.insufficientData).toBe(1);
        expect(await loadAlerts(user.hostId)).toHaveLength(0);
    });

    test('a route-scoped rule ignores other routes', async () => {
        const user = await createUserWithHost();
        await createRule(user, { route: '/api/slow' });
        const now = new Date();

        await addTraces(user.hostId, now, { route: '/api/fast', duration: 50 });
        await addTraces(user.hostId, now, { route: '/api/slow', duration: 50 });
        await addTraces(user.hostId, now, {
            route: '/api/other',
            duration: 9000
        });

        await evaluateApmRules(now);

        expect(await loadAlerts(user.hostId)).toHaveLength(0);

        await addTraces(user.hostId, now, {
            route: '/api/slow',
            count: 40,
            duration: 2000
        });
        await evaluateApmRules(now);

        const [alert] = await loadAlerts(user.hostId);
        expect(alert.route).toBe('/api/slow');
    });

    test('inactive rules are not evaluated', async () => {
        const user = await createUserWithHost();
        const rule = await createRule(user);
        const now = new Date();

        await request(app)
            .put(`/api/alert-rules/${rule.id}`)
            .set(authHeader(user.token))
            .send({ threshold: 500, is_active: false });

        await addTraces(user.hostId, now, { duration: 900 });
        const summary = await evaluateApmRules(now);

        expect(summary.evaluated).toBe(0);
    });
});

describe('maintenance window muting', () => {
    async function startMaintenance(userId) {
        await pool.query(
            `INSERT INTO maintenance_windows (user_id, reason, starts_at, ends_at)
             VALUES ($1, 'deploy', NOW() - INTERVAL '1 hour',
                     NOW() + INTERVAL '1 hour')`,
            [userId]
        );
    }

    test('does not alert while the user is in maintenance', async () => {
        const user = await createUserWithHost();
        await createRule(user);
        await startMaintenance(user.userId);
        const now = new Date();

        await addTraces(user.hostId, now, { duration: 900 });
        const summary = await evaluateApmRules(now);

        expect(summary.muted).toBe(1);
        expect(await loadAlerts(user.hostId)).toHaveLength(0);
        expect(notifyUser).not.toHaveBeenCalled();
    });

    test('alerts after maintenance ends if still breaching', async () => {
        const user = await createUserWithHost();
        await createRule(user);
        await startMaintenance(user.userId);
        const now = new Date();

        await addTraces(user.hostId, now, { duration: 900 });
        await evaluateApmRules(now);

        await pool.query('DELETE FROM maintenance_windows WHERE user_id = $1', [
            user.userId
        ]);
        await evaluateApmRules(now);

        expect(await loadAlerts(user.hostId)).toHaveLength(1);
        expect(sentTypes()).toEqual(['APM_ALERT']);
    });

    test('a recovery during maintenance is recorded but not announced', async () => {
        const user = await createUserWithHost();
        await createRule(user);
        const slowAt = new Date();
        const fastAt = new Date(slowAt.getTime() + 10 * MINUTE);

        await addTraces(user.hostId, slowAt, { duration: 900 });
        await addTraces(user.hostId, fastAt, { duration: 50 });

        await evaluateApmRules(slowAt);
        await startMaintenance(user.userId);
        const summary = await evaluateApmRules(fastAt);

        expect(summary.recovered).toBe(1);
        expect(sentTypes()).toEqual(['APM_ALERT']);

        const [alert] = await loadAlerts(user.hostId);
        expect(alert.resolved_at).not.toBeNull();
    });

    test("another user's maintenance window does not mute this user", async () => {
        const user = await createUserWithHost();
        const other = await createUserWithHost('other-host');
        await createRule(user);
        await startMaintenance(other.userId);
        const now = new Date();

        await addTraces(user.hostId, now, { duration: 900 });
        await evaluateApmRules(now);

        expect(await loadAlerts(user.hostId)).toHaveLength(1);
    });
});

describe('cross-user isolation', () => {
    test("cannot create a rule on another user's host", async () => {
        const owner = await createUserWithHost();
        const attacker = await createUserWithHost('attacker-host');

        const response = await request(app)
            .post('/api/alert-rules')
            .set(authHeader(attacker.token))
            .send({
                metric_name: 'apm_p95_ms',
                threshold: 100,
                host_id: owner.hostId
            });

        expect(response.status).toBe(404);
    });

    test("a rule row pointing at another user's host is never evaluated", async () => {
        const owner = await createUserWithHost();
        const attacker = await createUserWithHost('attacker-host');
        const now = new Date();

        await pool.query(
            `INSERT INTO alert_rules
                (user_id, metric_name, operator, threshold, duration,
                 host_id, window_minutes, min_requests)
             VALUES ($1, 'apm_p95_ms', '>', 100, 1, $2, 5, 1)`,
            [attacker.userId, owner.hostId]
        );

        await addTraces(owner.hostId, now, { duration: 900 });
        await evaluateApmRules(now);

        expect(await loadAlerts(owner.hostId)).toHaveLength(0);
        expect(notifyUser).not.toHaveBeenCalled();
    });

    test('an all-hosts rule only covers the rule owner\'s hosts', async () => {
        const owner = await createUserWithHost();
        const other = await createUserWithHost('other-host');
        const now = new Date();

        await createRule(owner, { host_id: null });

        await addTraces(owner.hostId, now, { duration: 900 });
        await addTraces(other.hostId, now, { duration: 900 });
        await evaluateApmRules(now);

        expect(await loadAlerts(owner.hostId)).toHaveLength(1);
        expect(await loadAlerts(other.hostId)).toHaveLength(0);
        expect(notifyUser.mock.calls.every(([id]) => id === owner.userId)).toBe(
            true
        );
    });

    test('alert history only shows the caller\'s APM alerts', async () => {
        const owner = await createUserWithHost();
        const other = await createUserWithHost('other-host');
        await createRule(owner);
        const now = new Date();

        await addTraces(owner.hostId, now, { duration: 900 });
        await evaluateApmRules(now);

        const mine = await request(app)
            .get('/api/alerts')
            .set(authHeader(owner.token));
        const theirs = await request(app)
            .get('/api/alerts')
            .set(authHeader(other.token));

        expect(mine.body).toHaveLength(1);
        expect(mine.body[0]).toMatchObject({
            metric_name: 'apm_p95_ms',
            resolved_at: null,
            route: null
        });
        expect(theirs.body).toHaveLength(0);
    });

    test("cannot delete another user's rule", async () => {
        const owner = await createUserWithHost();
        const attacker = await createUserWithHost('attacker-host');
        const rule = await createRule(owner);

        const response = await request(app)
            .delete(`/api/alert-rules/${rule.id}`)
            .set(authHeader(attacker.token));

        expect(response.status).toBe(404);
    });

    test('built-in metric rules can be deleted by their owner', async () => {
        const user = await createUserWithHost();
        const builtIn = await pool.query(
            `SELECT id FROM alert_rules
             WHERE user_id = $1 AND metric_name = 'cpu_usage'`,
            [user.userId]
        );

        const response = await request(app)
            .delete(`/api/alert-rules/${builtIn.rows[0].id}`)
            .set(authHeader(user.token));

        expect(response.status).toBe(200);
    });
});

describe('latency baseline anomalies', () => {
    async function seedHourlyHistory(hostId, now, hours = 14) {
        // One bucket per clock hour, placed around :20 so it stays inside
        // a single hour in any time zone.
        const hourMs = 60 * MINUTE;

        for (let h = 2; h < hours + 2; h += 1) {
            const at = new Date(
                Math.floor(now.getTime() / hourMs) * hourMs -
                    h * hourMs +
                    20 * MINUTE
            );

            await pool.query(
                `INSERT INTO traces
                    (host_id, method, route, status_code, duration_ms, timestamp)
                 SELECT $1, 'GET', '/api/orders', 200, $2::int,
                        $3::timestamptz + (g * INTERVAL '1 second')
                 FROM generate_series(1, 30) g`,
                [hostId, 100 + (h % 5) * 10, at]
            );
        }

        const hourStart = new Date(
            Math.floor(now.getTime() / hourMs) * hourMs
        );

        await rollupApm5Minute(pool, {
            from: new Date(hourStart.getTime() - (hours + 2) * hourMs),
            to: hourStart
        });
    }

    test('keeps one incident open while a route remains anomalous', async () => {
        const user = await createUserWithHost();
        const now = new Date();

        await seedHourlyHistory(user.hostId, now);
        expect(await recomputeApmBaselines()).toBe(1);

        await addTraces(user.hostId, now, {
            route: '/api/orders',
            count: 30,
            duration: 2000
        });

        expect(await detectApmAnomalies(now)).toBe(1);
        expect(await detectApmAnomalies(now)).toBe(0);

        const later = new Date(now.getTime() + 45 * MINUTE);
        await addTraces(user.hostId, later, {
            route: '/api/orders',
            count: 30,
            duration: 2000
        });
        expect(await detectApmAnomalies(later)).toBe(0);

        const response = await request(app)
            .get(`/api/anomalies?host_id=${user.hostId}`)
            .set(authHeader(user.token));

        expect(response.status).toBe(200);
        expect(response.body).toHaveLength(1);
        expect(response.body[0]).toMatchObject({
            metric_name: 'apm_p95_ms',
            route: '/api/orders'
        });
    });

    test('preserves incident status, closes on recovery and reopens on a new breach', async () => {
        const user = await createUserWithHost();
        const now = new Date();

        await seedHourlyHistory(user.hostId, now);
        await recomputeApmBaselines();

        await addTraces(user.hostId, now, {
            count: 30,
            duration: 2000
        });

        expect(await detectApmAnomalies(now)).toBe(1);

        let result = await pool.query(
            `SELECT id, status, ended_at
             FROM anomalies
             WHERE host_id = $1 AND metric_name = 'apm_p95_ms'`,
            [user.hostId]
        );

        expect(result.rows).toHaveLength(1);
        const firstIncidentId = result.rows[0].id;

        await pool.query(
            `UPDATE anomalies SET status = 'acknowledged' WHERE id = $1`,
            [firstIncidentId]
        );

        const continuedAt = new Date(now.getTime() + 5 * MINUTE);
        await addTraces(user.hostId, continuedAt, {
            count: 30,
            duration: 2200
        });

        expect(await detectApmAnomalies(continuedAt)).toBe(0);

        result = await pool.query(
            `SELECT id, status, ended_at
             FROM anomalies
             WHERE id = $1`,
            [firstIncidentId]
        );

        expect(result.rows[0]).toMatchObject({
            id: firstIncidentId,
            status: 'acknowledged',
            ended_at: null
        });

        const recoveredAt = new Date(now.getTime() + 10 * MINUTE);
        await addTraces(user.hostId, recoveredAt, {
            count: 30,
            duration: 110
        });

        expect(await detectApmAnomalies(recoveredAt)).toBe(0);

        result = await pool.query(
            `SELECT id, status, ended_at
             FROM anomalies
             WHERE id = $1`,
            [firstIncidentId]
        );

        expect(result.rows[0].status).toBe('acknowledged');
        expect(result.rows[0].ended_at).not.toBeNull();

        const breachedAgainAt = new Date(now.getTime() + 20 * MINUTE);
        await addTraces(user.hostId, breachedAgainAt, {
            count: 30,
            duration: 2500
        });

        expect(await detectApmAnomalies(breachedAgainAt)).toBe(1);

        result = await pool.query(
            `SELECT id, status, ended_at
             FROM anomalies
             WHERE host_id = $1 AND metric_name = 'apm_p95_ms'
             ORDER BY id`,
            [user.hostId]
        );

        expect(result.rows).toHaveLength(2);
        expect(result.rows[1].id).not.toBe(firstIncidentId);
        expect(result.rows[1].ended_at).toBeNull();
        expect(result.rows[1].status).toBe('open');
    });

    test('detects abnormal 5xx error rates', async () => {
        const user = await createUserWithHost();
        const now = new Date();

        await seedHourlyHistory(user.hostId, now);
        await recomputeApmBaselines();

        await addTraces(user.hostId, now, {
            count: 30,
            status: 503,
            duration: 110
        });

        expect(await detectApmAnomalies(now)).toBe(1);

        const result = await pool.query(
            `SELECT metric_name, value
             FROM anomalies
             WHERE host_id = $1`,
            [user.hostId]
        );

        expect(result.rows).toHaveLength(1);
        expect(result.rows[0].metric_name).toBe('apm_error_rate');
        expect(Number(result.rows[0].value)).toBe(100);
    });

    test('detects a significant non-zero throughput drop', async () => {
        const user = await createUserWithHost();
        const now = new Date();

        await seedHourlyHistory(user.hostId, now);
        await recomputeApmBaselines();

        await addTraces(user.hostId, now, {
            count: 1,
            status: 200,
            duration: 110
        });

        expect(await detectApmAnomalies(now)).toBe(1);

        const result = await pool.query(
            `SELECT metric_name, value, baseline_mean
             FROM anomalies
             WHERE host_id = $1`,
            [user.hostId]
        );

        expect(result.rows).toHaveLength(1);
        expect(result.rows[0].metric_name).toBe('apm_throughput_drop');
        expect(Number(result.rows[0].value)).toBe(1);
        expect(Number(result.rows[0].baseline_mean)).toBeGreaterThan(1);
    });
    test('does not flag normal latency', async () => {
        const user = await createUserWithHost();
        const now = new Date();

        await seedHourlyHistory(user.hostId, now);
        await recomputeApmBaselines();

        await addTraces(user.hostId, now, { count: 30, duration: 110 });

        expect(await detectApmAnomalies(now)).toBe(0);
    });

    test('does not flag a slow route with too little traffic', async () => {
        const user = await createUserWithHost();
        const now = new Date();

        await seedHourlyHistory(user.hostId, now);
        await recomputeApmBaselines();

        await addTraces(user.hostId, now, {
            route: '/api/orders',
            count: 5,
            duration: 9000
        });

        expect(await detectApmAnomalies(now)).toBe(0);
    });

    test('routes without enough history get no baseline', async () => {
        const user = await createUserWithHost();
        const now = new Date();

        await seedHourlyHistory(user.hostId, now, 3);

        expect(await recomputeApmBaselines()).toBe(0);
    });
});
