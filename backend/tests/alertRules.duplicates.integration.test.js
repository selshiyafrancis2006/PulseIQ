const { pool, resetDb, createUser, request, app, authHeader } = require('./helpers');

const post = (user, body) =>
    request(app).post('/api/alert-rules').set(authHeader(user.token)).send(body);

const put = (user, id, body) =>
    request(app).put(`/api/alert-rules/${id}`).set(authHeader(user.token)).send(body);

async function registerHost(user, name) {
    const response = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name });

    expect(response.status).toBe(201);

    return response.body.id;
}

const cpuRule = { metric_name: 'cpu_usage', operator: '>', threshold: 77, duration: 2 };

beforeEach(resetDb);

afterAll(async () => {
    await pool.end();
});

describe('duplicate host rules', () => {
    test('an identical rule is refused with 409 and names the existing rule', async () => {
        const user = await createUser();

        const first = await post(user, cpuRule);
        const second = await post(user, cpuRule);

        expect(first.status).toBe(201);
        expect(second.status).toBe(409);
        expect(second.body).toMatchObject({
            error: 'An identical alert rule already exists',
            existing_rule_id: first.body.id
        });

        const count = await pool.query(
            'SELECT COUNT(*)::int AS n FROM alert_rules WHERE user_id = $1 AND threshold = 77',
            [first.body.user_id]
        );

        expect(count.rows[0].n).toBe(1);
    });

    test('a rule identical to a default rule is refused', async () => {
        const user = await createUser();

        const response = await post(user, {
            metric_name: 'cpu_usage',
            operator: '>',
            threshold: 80,
            duration: 3,
            critical_threshold: 90
        });

        expect(response.status).toBe(409);
    });

    test('rules that differ in scope, metric, operator, threshold or duration are accepted', async () => {
        const user = await createUser();
        const hostId = await registerHost(user, 'web');

        await post(user, cpuRule);

        for (const change of [
            { host_id: hostId },
            { metric_name: 'memory_usage' },
            { operator: '>=' },
            { threshold: 78 },
            { duration: 3 }
        ]) {
            const response = await post(user, { ...cpuRule, ...change });

            expect(response.status).toBe(201);
        }
    });

    test('two simultaneous identical requests create only one rule', async () => {
        const user = await createUser();

        const responses = await Promise.all(
            Array.from({ length: 5 }, () => post(user, cpuRule))
        );

        expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
        expect(responses.filter((r) => r.status === 409)).toHaveLength(4);
    });

    test('another user can create the same rule', async () => {
        const first = await createUser();
        const second = await createUser();

        await post(first, cpuRule);

        expect((await post(second, cpuRule)).status).toBe(201);
    });

    test('editing a rule into a copy of another rule is refused', async () => {
        const user = await createUser();

        await post(user, cpuRule);
        const other = await post(user, { ...cpuRule, threshold: 70 });

        const response = await put(user, other.body.id, { threshold: 77 });

        expect(response.status).toBe(409);

        const stored = await pool.query(
            'SELECT threshold FROM alert_rules WHERE id = $1',
            [other.body.id]
        );

        expect(Number(stored.rows[0].threshold)).toBe(70);
    });

    test('saving a rule with its own values is not a duplicate of itself', async () => {
        const user = await createUser();
        const rule = await post(user, cpuRule);

        const response = await put(user, rule.body.id, { threshold: 77, duration: 2 });

        expect(response.status).toBe(200);
    });

    test('a rule that was duplicated before can still be disabled', async () => {
        const user = await createUser();
        const rule = await post(user, cpuRule);

        // Older data: a second identical rule created without the check.
        await pool.query(
            `INSERT INTO alert_rules (user_id, metric_name, operator, threshold, duration)
             VALUES ($1, 'cpu_usage', '>', 77, 2)`,
            [rule.body.user_id]
        );

        const response = await put(user, rule.body.id, { is_active: false });

        expect(response.status).toBe(200);
        expect(response.body.is_active).toBe(false);
    });
});

describe('duplicate APM rules', () => {
    const apmRule = {
        metric_name: 'apm_p95_ms',
        operator: '>',
        threshold: 750,
        duration: 2,
        window_minutes: 5,
        min_requests: 20,
        route: '/api/orders'
    };

    test('an identical APM rule is refused', async () => {
        const user = await createUser();

        expect((await post(user, apmRule)).status).toBe(201);

        const second = await post(user, apmRule);

        expect(second.status).toBe(409);
        expect(second.body.existing_rule_id).toEqual(expect.any(Number));
    });

    test('a different route, window or minimum is a different rule', async () => {
        const user = await createUser();

        await post(user, apmRule);

        for (const change of [
            { route: '/api/users' },
            { window_minutes: 10 },
            { min_requests: 50 },
            { service_name: 'checkout' }
        ]) {
            expect((await post(user, { ...apmRule, ...change })).status).toBe(201);
        }
    });

    test('editing an APM rule into a copy is refused', async () => {
        const user = await createUser();

        await post(user, apmRule);
        const other = await post(user, { ...apmRule, route: '/api/users' });

        const response = await put(user, other.body.id, { route: '/api/orders' });

        expect(response.status).toBe(409);
    });
});

describe('rule details', () => {
    test('rules carry the host name instead of only the host id', async () => {
        const user = await createUser();
        const hostId = await registerHost(user, 'checkout-api');

        await post(user, { ...cpuRule, host_id: hostId });

        const response = await request(app)
            .get('/api/alert-rules')
            .set(authHeader(user.token));

        const scoped = response.body.find((rule) => rule.host_id === hostId);
        const global = response.body.find((rule) => rule.host_id === null);

        expect(scoped.host_name).toBe('checkout-api');
        expect(global.host_name).toBeNull();
    });

    test('a rule lists the hosts it is firing on right now', async () => {
        const user = await createUser();
        const web = await registerHost(user, 'web');
        const db = await registerHost(user, 'db');
        const idle = await registerHost(user, 'idle');

        const rule = await post(user, cpuRule);

        await pool.query(
            `INSERT INTO alert_rule_states (host_id, rule_id, is_breaching)
             VALUES ($1, $4, true), ($2, $4, true), ($3, $4, false)`,
            [web, db, idle, rule.body.id]
        );

        const response = await request(app)
            .get('/api/alert-rules')
            .set(authHeader(user.token));

        const listed = response.body.find((item) => item.id === rule.body.id);

        expect(listed.firing).toEqual([
            { host_id: db, host_name: 'db' },
            { host_id: web, host_name: 'web' }
        ]);

        const quiet = response.body.find((item) => item.id !== rule.body.id);

        expect(quiet.firing).toEqual([]);
    });
});
