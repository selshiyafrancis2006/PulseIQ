const { pool, resetDb, createUser, request, app, authHeader } = require('./helpers');
const { cleanupAlerts } = require('../src/services/alertRetention.service');

async function createHost() {
    const user = await createUser();
    const response = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name: `retention-${Date.now()}` });

    const owner = await pool.query('SELECT user_id FROM hosts WHERE id = $1', [response.body.id]);

    return { hostId: response.body.id, userId: owner.rows[0].user_id };
}

async function addAlert(hostId, daysOld, overrides = {}) {
    const alert = { metric_name: 'cpu_usage', resolved_at: null, rule_id: null, ...overrides };

    const result = await pool.query(
        `INSERT INTO alerts
            (metric_name, metric_value, average_value, host_id, timestamp,
             resolved_at, rule_id)
         VALUES ($1, 95, 80, $2, NOW() - ($3::int * INTERVAL '1 day'), $4, $5)
         RETURNING id`,
        [alert.metric_name, hostId, daysOld, alert.resolved_at, alert.rule_id]
    );

    return result.rows[0].id;
}

const remaining = async () =>
    (await pool.query('SELECT id FROM alerts ORDER BY id')).rows.map((row) => row.id);

beforeEach(resetDb);

afterAll(async () => {
    await pool.end();
});

describe('alert retention', () => {
    test('removes alerts older than the retention period and keeps newer ones', async () => {
        const { hostId } = await createHost();

        const old = await addAlert(hostId, 120);
        const recent = await addAlert(hostId, 10);

        const result = await cleanupAlerts({ alertRetentionDays: 90 });

        expect(result.alertsDeleted).toBe(1);
        expect(await remaining()).toEqual([recent]);
        expect(await remaining()).not.toContain(old);
    });

    test('keeps only the exact old alert linked to a breaching rule', async () => {
        const { hostId, userId } = await createHost();

        const rule = await pool.query(
            `INSERT INTO alert_rules (user_id, metric_name, operator, threshold, duration)
             VALUES ($1, 'memory_usage', '>', 50, 1) RETURNING id`,
            [userId]
        );

        const open = await addAlert(hostId, 200, {
            metric_name: 'memory_usage',
            rule_id: rule.rows[0].id
        });
        await addAlert(hostId, 200, {
            metric_name: 'memory_usage',
            rule_id: rule.rows[0].id
        });
        await addAlert(hostId, 200, { metric_name: 'cpu_usage' });

        await pool.query(
            `INSERT INTO alert_rule_states
                (host_id, rule_id, is_breaching, open_alert_id)
             VALUES ($1, $2, true, $3)`,
            [hostId, rule.rows[0].id, open]
        );

        await cleanupAlerts({ alertRetentionDays: 90 });

        expect(await remaining()).toEqual([open]);
    });

    test('keeps old APM alerts that are still open but removes resolved ones', async () => {
        const { hostId, userId } = await createHost();

        const rule = await pool.query(
            `INSERT INTO alert_rules (user_id, metric_name, operator, threshold, duration)
             VALUES ($1, 'apm_p95_ms', '>', 321, 1) RETURNING id`,
            [userId]
        );

        const ruleId = rule.rows[0].id;
        const open = await addAlert(hostId, 200, { metric_name: 'apm_p95_ms', rule_id: ruleId });

        await addAlert(hostId, 200, {
            metric_name: 'apm_p95_ms',
            rule_id: ruleId,
            resolved_at: new Date(Date.now() - 100 * 86400000).toISOString()
        });

        await cleanupAlerts({ alertRetentionDays: 90 });

        expect(await remaining()).toEqual([open]);
    });

    test('counts the retention period from resolved_at, not the trigger time', async () => {
        const { hostId } = await createHost();
        const daysAgo = (days) => new Date(Date.now() - days * 86400000).toISOString();

        const resolvedYesterday = await addAlert(hostId, 100, { resolved_at: daysAgo(1) });
        await addAlert(hostId, 200, { resolved_at: daysAgo(100) });

        const result = await cleanupAlerts({ alertRetentionDays: 90 });

        expect(result.alertsDeleted).toBe(1);
        expect(await remaining()).toEqual([resolvedYesterday]);
    });

    test('deletes in batches until nothing old is left', async () => {
        const { hostId } = await createHost();

        for (let i = 0; i < 7; i += 1) {
            await addAlert(hostId, 365);
        }

        const keep = await addAlert(hostId, 1);

        const result = await cleanupAlerts({ alertRetentionDays: 30, batchSize: 3 });

        expect(result.alertsDeleted).toBe(7);
        expect(await remaining()).toEqual([keep]);
    });

    test('0 days keeps alerts forever', async () => {
        const { hostId } = await createHost();

        await addAlert(hostId, 1000);

        const result = await cleanupAlerts({ alertRetentionDays: 0 });

        expect(result.alertsDeleted).toBe(0);
        expect(await remaining()).toHaveLength(1);
    });

    test('removes finished notification records but not ones still being retried', async () => {
        const { userId } = await createHost();

        const insert = (status, daysOld) => pool.query(
            `INSERT INTO alert_notification_outbox
                (user_id, group_key, event, status, finished_at, created_at)
             VALUES ($1, 'k', '{}', $2::varchar,
                     CASE WHEN $2::varchar = 'pending' THEN NULL
                          ELSE NOW() - ($3::int * INTERVAL '1 day') END,
                     NOW() - ($3::int * INTERVAL '1 day'))`,
            [userId, status, daysOld]
        );

        await insert('sent', 30);
        await insert('failed', 30);
        await insert('suppressed', 30);
        await insert('sent', 2);
        await insert('pending', 30);

        const result = await cleanupAlerts({ outboxRetentionDays: 14 });

        expect(result.outboxDeleted).toBe(3);

        const left = await pool.query(
            'SELECT status FROM alert_notification_outbox ORDER BY id'
        );

        expect(left.rows.map((row) => row.status)).toEqual(['sent', 'pending']);
    });
});
