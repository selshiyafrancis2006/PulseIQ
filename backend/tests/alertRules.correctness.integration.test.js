const fs = require('fs');
const path = require('path');

jest.mock('../src/services/notification.service', () => ({
    ...jest.requireActual('../src/services/notification.service'),
    notifyUser: jest.fn().mockResolvedValue([])
}));

const {
    pool,
    resetDb,
    createUser,
    request,
    app,
    authHeader
} = require('./helpers');

const { evaluateAlerts } = require('../src/services/alert.service');

async function setup(rule = {}) {
    const user = await createUser();
    const host = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name: `correctness-${Math.random()}` });

    expect(host.status).toBe(201);
    await pool.query('UPDATE alert_rules SET is_active = false');

    const created = await createRule(user, {
        metric_name: 'cpu_usage', operator: '>', threshold: 80, ...rule
    });

    expect(created.status).toBe(201);

    return { user, hostId: host.body.id, ruleId: created.body.id };
}

const createRule = (user, body) =>
    request(app).post('/api/alert-rules').set(authHeader(user.token)).send(body);

const putRule = (user, id, body) =>
    request(app).put(`/api/alert-rules/${id}`).set(authHeader(user.token)).send(body);

const deleteRule = (user, id) =>
    request(app).delete(`/api/alert-rules/${id}`).set(authHeader(user.token));

const cpu = (hostId, value, extra = {}) =>
    evaluateAlerts({ host_id: hostId, cpu_usage: value, ...extra });

async function alertsFor(hostId) {
    const result = await pool.query(
        'SELECT * FROM alerts WHERE host_id = $1 ORDER BY id',
        [hostId]
    );

    return result.rows;
}

beforeEach(async () => {
    await resetDb();
});

afterAll(async () => {
    await pool.end();
});

test('a host alert records its rule and resolves on recovery', async () => {
    const { hostId, ruleId } = await setup();

    await cpu(hostId, 95);
    let [alert] = await alertsFor(hostId);
    expect(alert.rule_id).toBe(ruleId);
    expect(alert.resolved_at).toBeNull();

    await cpu(hostId, 40);
    [alert] = await alertsFor(hostId);
    expect(alert.resolved_at).not.toBeNull();
});

test.each([
    ['disabling', (user, id) => putRule(user, id, { is_active: false })],
    ['deleting', (user, id) => deleteRule(user, id)]
])('%s a rule closes its open alert', async (_name, change) => {
    const { user, hostId, ruleId } = await setup();

    await cpu(hostId, 95);
    expect((await change(user, ruleId)).status).toBe(200);

    const [alert] = await alertsFor(hostId);
    expect(alert.resolved_at).not.toBeNull();
});

test('a rule keeps the severity chosen for it', async () => {
    const { user, hostId, ruleId } = await setup({ severity: 'critical', threshold: 50 });

    await cpu(hostId, 60);
    expect((await alertsFor(hostId))[0].severity).toBe('Critical');

    const updated = await putRule(user, ruleId, { severity: 'warning' });
    expect(updated.body.severity).toBe('warning');
    expect((await putRule(user, ruleId, { severity: 'info' })).status).toBe(400);
});

test('a low-value rule is not Critical just because the value is high', async () => {
    const { hostId } = await setup({ operator: '<', threshold: 99 });

    await cpu(hostId, 92);

    expect((await alertsFor(hostId))[0].severity).toBe('Warning');
});

test('an old replayed sample neither raises nor resolves an alert', async () => {
    const { hostId } = await setup();
    const old = new Date(Date.now() - 6 * 60 * 60 * 1000);

    await cpu(hostId, 95, { collected_at: old });
    expect(await alertsFor(hostId)).toHaveLength(0);

    await cpu(hostId, 95, { collected_at: new Date() });
    await cpu(hostId, 40, { collected_at: old });
    expect((await alertsFor(hostId))[0].resolved_at).toBeNull();
});

test('an APM rule created as disabled stays disabled', async () => {
    const user = await createUser();

    const created = await createRule(user, {
        metric_name: 'apm_p95_ms', threshold: 500, is_active: false
    });

    expect(created.status).toBe(201);
    expect(created.body.is_active).toBe(false);
});

test('a host rule cannot be edited into an APM rule', async () => {
    const { user, ruleId } = await setup();

    const response = await putRule(user, ruleId, {
        metric_name: 'apm_throughput_drop', operator: '<', duration: 3000
    });

    expect(response.status).toBe(400);
});

test('default host rules can be deleted like any other rule', async () => {
    const user = await createUser();
    const rules = await request(app).get('/api/alert-rules').set(authHeader(user.token));
    const defaults = rules.body.filter((rule) => rule.is_default);

    expect(defaults.length).toBeGreaterThan(0);

    for (const rule of defaults) {
        expect((await deleteRule(user, rule.id)).status).toBe(200);
    }
});

test('alert correctness migration is safely re-applied', async () => {
    const { user, ruleId } = await setup({ severity: 'warning' });

    const changed = await putRule(user, ruleId, { severity: 'critical' });
    expect(changed.status).toBe(200);

    const migrationSql = fs.readFileSync(
        path.join(__dirname, '../migrations/20261215_alert_rule_correctness.sql'),
        'utf8'
    );

    await pool.query(migrationSql);
    await pool.query(migrationSql);

    const rule = await pool.query(
        'SELECT severity FROM alert_rules WHERE id = $1',
        [ruleId]
    );

    expect(rule.rows[0].severity).toBe('critical');

    const triggers = await pool.query(`
        SELECT COUNT(*)::int AS count
        FROM pg_trigger
        WHERE tgrelid = 'alert_rules'::regclass
          AND NOT tgisinternal
          AND tgname IN (
              'trg_alert_rule_state_reset',
              'trg_alert_rule_delete'
          )
    `);

    expect(triggers.rows[0].count).toBe(2);
});
