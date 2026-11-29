const fs = require('fs');
const path = require('path');
const {
    app,
    pool,
    request,
    resetDb,
    createUser,
    authHeader
} = require('./helpers');

const cleanupSql = fs.readFileSync(
    path.join(__dirname, '../migrations/20261203_apm_legacy_alert_cleanup.sql'),
    'utf8'
);

let hostId;
let ruleId;

beforeAll(async () => {
    await resetDb();

    const user = await createUser();
    const host = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name: 'cleanup-host' });
    hostId = host.body.id;

    const rule = await pool.query(
        `INSERT INTO alert_rules (metric_name, operator, threshold, duration, user_id)
         SELECT 'apm_p95_ms', '>', 1000, 3, id FROM users WHERE email = $1
         RETURNING id`,
        [user.email]
    );
    ruleId = rule.rows[0].id;
});

afterAll(async () => {
    await pool.end();
});

test('resolves orphaned legacy alerts and resets breach states without an open alert', async () => {
    const legacy = await pool.query(
        `INSERT INTO alerts (metric_name, metric_value, average_value, severity, host_id)
         VALUES ('apm_p95_ms', 1500, 1000, 'Warning', $1) RETURNING id`,
        [hostId]
    );
    const tracked = await pool.query(
        `INSERT INTO alerts (metric_name, metric_value, average_value, severity, host_id, rule_id)
         VALUES ('apm_p95_ms', 1700, 1000, 'Warning', $1, $2) RETURNING id`,
        [hostId, ruleId]
    );
    const hostMetric = await pool.query(
        `INSERT INTO alerts (metric_name, metric_value, average_value, severity, host_id)
         VALUES ('cpu_usage', 99, 80, 'Critical', $1) RETURNING id`,
        [hostId]
    );

    await pool.query(
        `INSERT INTO alert_rule_states (host_id, rule_id, consecutive_breaches, is_breaching)
         VALUES ($1, $2, 0, true)`,
        [hostId, ruleId]
    );

    await pool.query(cleanupSql);
    // Safe to run again.
    await pool.query(cleanupSql);

    const resolved = async (id) =>
        (await pool.query('SELECT resolved_at FROM alerts WHERE id = $1', [id])).rows[0].resolved_at;

    expect(await resolved(legacy.rows[0].id)).not.toBeNull();
    // A rule-tracked alert and non-APM alerts are left alone.
    expect(await resolved(tracked.rows[0].id)).toBeNull();
    expect(await resolved(hostMetric.rows[0].id)).toBeNull();

    const state = await pool.query(
        'SELECT is_breaching FROM alert_rule_states WHERE host_id = $1 AND rule_id = $2',
        [hostId, ruleId]
    );
    expect(state.rows[0].is_breaching).toBe(false);
});

test('keeps a breach state that has a tracked open alert', async () => {
    const alert = await pool.query(
        `INSERT INTO alerts (metric_name, metric_value, average_value, severity, host_id, rule_id)
         VALUES ('apm_p95_ms', 2000, 1000, 'Warning', $1, $2) RETURNING id`,
        [hostId, ruleId]
    );

    await pool.query(
        `UPDATE alert_rule_states
            SET is_breaching = true, open_alert_id = $3
          WHERE host_id = $1 AND rule_id = $2`,
        [hostId, ruleId, alert.rows[0].id]
    );

    await pool.query(cleanupSql);

    const state = await pool.query(
        'SELECT is_breaching FROM alert_rule_states WHERE host_id = $1 AND rule_id = $2',
        [hostId, ruleId]
    );
    expect(state.rows[0].is_breaching).toBe(true);
});