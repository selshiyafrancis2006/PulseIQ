jest.mock('../src/services/notification.service', () => ({
    ...jest.requireActual('../src/services/notification.service'),
    notifyUser: jest.fn().mockResolvedValue([{ channel_id: 1, ok: true }])
}));

const { pool, resetDb, createUser, request, app, authHeader } = require('./helpers');
const { notifyUser } = require('../src/services/notification.service');
const { evaluateAlerts } = require('../src/services/alert.service');
const { checkNoData } = require('../src/services/alertNoData.service');
const { cleanupAlerts } = require('../src/services/alertRetention.service');

beforeEach(async () => {
    await resetDb();
    notifyUser.mockClear();
    notifyUser.mockResolvedValue([{ channel_id: 1, ok: true }]);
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
        .send({ name: `t3-${counter}-${Date.now()}` });

    // Only the rules under test stay active.
    await pool.query('UPDATE alert_rules SET is_active = false WHERE user_id = $1', [user.id]);

    return { user, hostId: host.body.id };
}

const api = (user) => ({
    post: (path, body) => request(app).post(`/api/${path}`).set(authHeader(user.token)).send(body),
    put: (path, body) => request(app).put(`/api/${path}`).set(authHeader(user.token)).send(body),
    get: (path) => request(app).get(`/api/${path}`).set(authHeader(user.token))
});

const cpuRule = (extra = {}) => ({
    metric_name: 'cpu_usage', operator: '>', threshold: 80, duration: 1, ...extra
});

const alertsFor = async (hostId) =>
    (await pool.query('SELECT * FROM alerts WHERE host_id = $1 ORDER BY id', [hostId])).rows;

const outbox = async () =>
    (await pool.query('SELECT * FROM alert_notification_outbox ORDER BY id')).rows;

describe('17. warning and critical thresholds', () => {
    test('a rule with both levels raises Warning, then escalates to Critical', async () => {
        const { user, hostId } = await setup();
        const created = await api(user).post('alert-rules', cpuRule({ critical_threshold: 95 }));

        expect(created.status).toBe(201);
        expect(created.body.critical_threshold).toBe(95);
        expect(created.body.severity).toBe('warning');

        await evaluateAlerts({ host_id: hostId, cpu_usage: 85 });
        let alerts = await alertsFor(hostId);
        expect(alerts).toHaveLength(1);
        expect(alerts[0].severity).toBe('warning');
        expect(alerts[0].average_value).toBe(80);

        await evaluateAlerts({ host_id: hostId, cpu_usage: 97 });
        alerts = await alertsFor(hostId);
        expect(alerts).toHaveLength(1);
        expect(alerts[0].severity).toBe('critical');
        expect(alerts[0].metric_value).toBe(97);
        expect(alerts[0].average_value).toBe(95);

        const sent = (await outbox()).map(r => r.event.severity);
        expect(sent).toEqual(['Warning', 'Critical']);
    });

    test('there is no hardcoded 90%: a plain warning rule stays Warning at 99%', async () => {
        const { user, hostId } = await setup();
        await api(user).post('alert-rules', cpuRule());
        await evaluateAlerts({ host_id: hostId, cpu_usage: 99 });

        expect((await alertsFor(hostId))[0].severity).toBe('warning');
    });

    test('default CPU and memory rules carry the old 90% as a critical threshold', async () => {
        const user = await createUser();
        const rules = (await api(user).get('alert-rules')).body;

        expect(rules.find(r => r.metric_name === 'cpu_usage').critical_threshold).toBe(90);
        expect(rules.find(r => r.metric_name === 'memory_usage').critical_threshold).toBe(90);
    });

    test.each([
        [{ critical_threshold: 70 }, 'higher'],
        [{ operator: '<', threshold: 20, critical_threshold: 30 }, 'lower'],
        [{ critical_threshold: 101 }, 'exceed 100'],
        [{ critical_threshold: 95, severity: 'critical' }, 'severity warning']
    ])('rejects an inconsistent critical threshold %j', async (extra, text) => {
        const { user } = await setup();
        const response = await api(user).post('alert-rules', cpuRule(extra));

        expect(response.status).toBe(400);
        expect(response.body.error).toContain(text);
    });

    test('editing a rule re-checks the merged levels and can add a critical level', async () => {
        const { user } = await setup();
        const rule = (await api(user).post('alert-rules', cpuRule({ severity: 'critical' }))).body;

        const added = await api(user).put(`alert-rules/${rule.id}`, { critical_threshold: 95 });
        expect(added.status).toBe(200);
        expect(added.body.severity).toBe('warning');

        const bad = await api(user).put(`alert-rules/${rule.id}`, { threshold: 96 });
        expect(bad.status).toBe(400);

        const cleared = await api(user).put(`alert-rules/${rule.id}`, { critical_threshold: null });
        expect(cleared.status).toBe(200);
        expect(cleared.body.critical_threshold).toBeNull();
    });

    test('rules that differ only in their critical threshold are not duplicates', async () => {
        const { user } = await setup();

        expect((await api(user).post('alert-rules', cpuRule({ critical_threshold: 90 }))).status).toBe(201);
        expect((await api(user).post('alert-rules', cpuRule({ critical_threshold: 95 }))).status).toBe(201);
        expect((await api(user).post('alert-rules', cpuRule({ critical_threshold: 95 }))).status).toBe(409);
    });
});

describe('18. recovery threshold', () => {
    test('a value hovering around the threshold does not flap', async () => {
        const { user, hostId } = await setup();
        await api(user).post('alert-rules', cpuRule({ recovery_threshold: 70 }));

        for (const value of [85, 78, 82, 75]) {
            await evaluateAlerts({ host_id: hostId, cpu_usage: value });
        }

        let alerts = await alertsFor(hostId);
        expect(alerts).toHaveLength(1);
        expect(alerts[0].resolved_at).toBeNull();
        expect(await outbox()).toHaveLength(1);

        await evaluateAlerts({ host_id: hostId, cpu_usage: 69 });
        alerts = await alertsFor(hostId);
        expect(alerts[0].resolved_at).not.toBeNull();
        expect((await outbox()).map(r => r.event.type))
            .toEqual(['HOST_METRIC_ALERT', 'HOST_METRIC_RECOVERED']);
    });

    test('must lie inside the warning threshold', async () => {
        const { user } = await setup();
        const response = await api(user).post('alert-rules', cpuRule({ recovery_threshold: 85 }));

        expect(response.status).toBe(400);
        expect(response.body.error).toContain('recovery_threshold');
    });
});

describe('19. time-based duration', () => {
    test('fires once the breach has lasted long enough, measured on sample time', async () => {
        const { user, hostId } = await setup();
        const created = await api(user).post('alert-rules', cpuRule({ duration_seconds: 120 }));
        expect(created.body.duration_seconds).toBe(120);

        const now = Date.now();
        const at = (secondsAgo) => new Date(now - secondsAgo * 1000).toISOString();

        for (const secondsAgo of [100, 60, 20]) {
            await evaluateAlerts({ host_id: hostId, cpu_usage: 90, collected_at: at(secondsAgo) });
        }
        expect(await alertsFor(hostId)).toHaveLength(0);

        await evaluateAlerts({ host_id: hostId, cpu_usage: 90, collected_at: at(-30) });
        // 100s -> -30s is 130s of breaching samples.
        expect(await alertsFor(hostId)).toHaveLength(1);
    });

    test('a dip below the threshold restarts the timer', async () => {
        const { user, hostId } = await setup();
        await api(user).post('alert-rules', cpuRule({ duration_seconds: 60 }));
        const now = Date.now();
        const at = (s) => new Date(now - s * 1000).toISOString();

        await evaluateAlerts({ host_id: hostId, cpu_usage: 90, collected_at: at(80) });
        await evaluateAlerts({ host_id: hostId, cpu_usage: 10, collected_at: at(50) });
        await evaluateAlerts({ host_id: hostId, cpu_usage: 90, collected_at: at(40) });
        await evaluateAlerts({ host_id: hostId, cpu_usage: 90, collected_at: at(10) });

        expect(await alertsFor(hostId)).toHaveLength(0);
    });

    test('is validated', async () => {
        const { user } = await setup();

        expect((await api(user).post('alert-rules', cpuRule({ duration_seconds: 0 }))).status).toBe(400);
        expect((await api(user).post('alert-rules', cpuRule({ duration_seconds: 90000 }))).status).toBe(400);
    });
});

describe('20. threshold preview', () => {
    async function seed(hostId, values, everyMinutes = 5) {
        const start = Date.now() - values.length * everyMinutes * 60000;

        for (const [index, value] of values.entries()) {
            await pool.query(
                `INSERT INTO metric_observations
                    (host_id, sample_id, metric_name, value, unit, tags, collected_at)
                 VALUES ($1, gen_random_uuid(), 'cpu_usage', $2, '%', '{}', $3)`,
                [hostId, value, new Date(start + index * everyMinutes * 60000)]
            );
        }
    }

    test('counts how often the rule would have fired and returns a chart series', async () => {
        const { user, hostId } = await setup();
        await seed(hostId, [50, 85, 90, 50, 50, 85, 50, 96, 97, 50]);

        const response = await api(user).post('alert-rules/preview', cpuRule({
            critical_threshold: 95
        }));

        expect(response.status).toBe(200);
        expect(response.body.total_fires).toBe(3);
        expect(response.body.critical_fires).toBe(1);
        expect(response.body.hosts[0]).toMatchObject({ host_id: hostId, fires: 3 });
        expect(response.body.chart.host_id).toBe(hostId);
        expect(response.body.chart.points.length).toBeGreaterThan(0);
        expect(response.body.chart.firings).toHaveLength(3);
        expect(response.body.thresholds).toMatchObject({ warning: 80, critical: 95 });
    });

    test('shows the effect of a recovery threshold', async () => {
        const { user, hostId } = await setup();
        await seed(hostId, [85, 78, 85, 78, 85, 78]);

        const plain = await api(user).post('alert-rules/preview', cpuRule());
        const damped = await api(user).post('alert-rules/preview', cpuRule({ recovery_threshold: 70 }));

        expect(plain.body.total_fires).toBe(3);
        expect(damped.body.total_fires).toBe(1);
    });

    test('saves nothing and only sees the caller\'s hosts', async () => {
        const mine = await setup();
        const other = await setup();
        await seed(other.hostId, [95, 95, 95]);

        const response = await api(mine.user).post('alert-rules/preview', cpuRule());
        expect(response.body.total_fires).toBe(0);

        const foreign = await api(mine.user).post('alert-rules/preview', cpuRule({ host_id: other.hostId }));
        expect(foreign.status).toBe(404);

        expect(await alertsFor(mine.hostId)).toHaveLength(0);
        expect((await pool.query(
            'SELECT COUNT(*)::int AS n FROM alert_rules WHERE user_id = $1 AND is_active', [mine.user.id]
        )).rows[0].n).toBe(0);
    });

    test('validates its input', async () => {
        const { user } = await setup();

        expect((await api(user).post('alert-rules/preview', cpuRule({ hours: 500 }))).status).toBe(400);
        expect((await api(user).post('alert-rules/preview', { metric_name: 'cpu_usage' })).status).toBe(400);
        expect((await api(user).post('alert-rules/preview', cpuRule({ notification_routing: 'ALL' }))).status).toBe(400);
    });
});

describe('21. per-rule channels and re-notify interval', () => {
    async function channel(user, name) {
        const result = await pool.query(
            `INSERT INTO notification_channels (user_id, type, name, email, email_verified_at)
             VALUES ($1, 'email', $2, $3, NOW()) RETURNING id`,
            [user.id, name, `${name}@example.com`]
        );

        return result.rows[0].id;
    }

    test('a rule routed to selected channels only notifies those', async () => {
        const { user, hostId } = await setup();
        const first = await channel(user, 'first');
        const second = await channel(user, 'second');

        const created = await api(user).post('alert-rules', cpuRule({
            notification_routing: 'SELECTED', channel_ids: [second]
        }));

        expect(created.status).toBe(201);
        expect(created.body.channel_ids).toEqual([second]);

        await evaluateAlerts({ host_id: hostId, cpu_usage: 90 });

        expect(notifyUser).toHaveBeenCalledTimes(1);
        const [, , channelIds, bypass] = notifyUser.mock.calls[0];
        expect(channelIds).toEqual([second]);
        expect(channelIds).not.toContain(first);
        expect(bypass).toBe(true);

        await evaluateAlerts({ host_id: hostId, cpu_usage: 10 });
        expect(notifyUser.mock.calls[1][2]).toEqual([second]);
    });

    test('ALL (the default) still reaches every channel', async () => {
        const { user, hostId } = await setup();
        await api(user).post('alert-rules', cpuRule());
        await evaluateAlerts({ host_id: hostId, cpu_usage: 90 });

        expect(notifyUser.mock.calls[0][2]).toBeNull();
    });

    test('validates channel ownership and selection', async () => {
        const mine = await setup();
        const other = await setup();
        const foreign = await channel(other.user, 'foreign');

        const stranger = await api(mine.user).post('alert-rules', cpuRule({
            notification_routing: 'SELECTED', channel_ids: [foreign]
        }));
        expect(stranger.status).toBe(400);

        const empty = await api(mine.user).post('alert-rules', cpuRule({
            notification_routing: 'SELECTED', channel_ids: []
        }));
        expect(empty.status).toBe(400);

        const stray = await api(mine.user).post('alert-rules', cpuRule({ channel_ids: [foreign] }));
        expect(stray.status).toBe(400);
    });

    test('switching back to ALL clears the selection; deleting a channel leaves nobody to tell', async () => {
        const { user, hostId } = await setup();
        const only = await channel(user, 'only');
        const rule = (await api(user).post('alert-rules', cpuRule({
            notification_routing: 'SELECTED', channel_ids: [only]
        }))).body;

        await request(app).delete(`/api/notification-channels/${only}`).set(authHeader(user.token));
        await evaluateAlerts({ host_id: hostId, cpu_usage: 90 });

        const rows = await outbox();
        expect(rows[0].status).toBe('suppressed');
        expect(notifyUser).not.toHaveBeenCalled();

        const back = await api(user).put(`alert-rules/${rule.id}`, { notification_routing: 'ALL' });
        expect(back.status).toBe(200);
        expect(back.body.channel_ids).toEqual([]);
    });

    test('re-notifies while the alert stays open, once per interval', async () => {
        const { user, hostId } = await setup();
        const rule = (await api(user).post('alert-rules', cpuRule({ renotify_minutes: 15 }))).body;
        expect(rule.renotify_minutes).toBe(15);

        await evaluateAlerts({ host_id: hostId, cpu_usage: 90 });
        await evaluateAlerts({ host_id: hostId, cpu_usage: 91 });
        expect(await outbox()).toHaveLength(1);

        await pool.query(
            "UPDATE alert_rule_states SET last_notified_at = NOW() - INTERVAL '16 minutes' WHERE rule_id = $1",
            [rule.id]
        );
        await evaluateAlerts({ host_id: hostId, cpu_usage: 92 });
        await evaluateAlerts({ host_id: hostId, cpu_usage: 92 });

        const rows = await outbox();
        expect(rows).toHaveLength(2);
        expect(rows[1].event).toMatchObject({ type: 'HOST_METRIC_ALERT', reminder: true });
        expect(rows[1].event.message).toContain('still');
    });

    test('acknowledging stops reminders until the alert escalates', async () => {
        const { user, hostId } = await setup();
        const rule = (await api(user).post('alert-rules', cpuRule({
            renotify_minutes: 15, critical_threshold: 95
        }))).body;
        const overdue = () => pool.query(
            "UPDATE alert_rule_states SET last_notified_at = NOW() - INTERVAL '16 minutes' WHERE rule_id = $1",
            [rule.id]
        );

        await evaluateAlerts({ host_id: hostId, cpu_usage: 90 });
        await pool.query(
            'UPDATE alerts SET acknowledged_at = NOW(), acknowledged_by = $1',
            [user.id]
        );
        await overdue();
        await evaluateAlerts({ host_id: hostId, cpu_usage: 91 });
        expect(await outbox()).toHaveLength(1);

        await evaluateAlerts({ host_id: hostId, cpu_usage: 99 });
        expect(await outbox()).toHaveLength(2);

        const alert = await pool.query('SELECT acknowledged_at, acknowledged_by FROM alerts');
        expect(alert.rows[0]).toEqual({ acknowledged_at: null, acknowledged_by: null });

        await overdue();
        await evaluateAlerts({ host_id: hostId, cpu_usage: 99 });
        expect(await outbox()).toHaveLength(3);
    });

    test('never re-notifies without an interval, nor while muted by maintenance', async () => {
        const { user, hostId } = await setup();
        const plain = (await api(user).post('alert-rules', cpuRule())).body;

        await evaluateAlerts({ host_id: hostId, cpu_usage: 90 });
        await pool.query(
            "UPDATE alert_rule_states SET last_notified_at = NOW() - INTERVAL '3 days' WHERE rule_id = $1",
            [plain.id]
        );
        await evaluateAlerts({ host_id: hostId, cpu_usage: 90 });
        expect(await outbox()).toHaveLength(1);

        await pool.query('UPDATE alert_rules SET renotify_minutes = 5 WHERE id = $1', [plain.id]);
        await pool.query(
            `INSERT INTO maintenance_windows (user_id, monitor_id, reason, starts_at, ends_at)
             VALUES ($1, NULL, 'test', NOW() - INTERVAL '1 hour', NOW() + INTERVAL '1 hour')`,
            [user.id]
        );
        await evaluateAlerts({ host_id: hostId, cpu_usage: 90 });
        expect(await outbox()).toHaveLength(1);
    });

    test('validates the interval', async () => {
        const { user } = await setup();

        expect((await api(user).post('alert-rules', cpuRule({ renotify_minutes: 1 }))).status).toBe(400);
        expect((await api(user).post('alert-rules', cpuRule({ renotify_minutes: 99999 }))).status).toBe(400);
    });
});

describe('22. no data', () => {
    async function onlineHostWithMetric(hostId, ageMinutes) {
        await pool.query('UPDATE hosts SET last_seen_at = NOW() WHERE id = $1', [hostId]);
        await pool.query(
            `INSERT INTO metric_observations
                (host_id, sample_id, metric_name, value, unit, tags, collected_at)
             VALUES ($1, gen_random_uuid(), 'cpu_usage', 10, '%', '{}', NOW() - $2::interval)`,
            [hostId, `${ageMinutes} minutes`]
        );
    }

    test('alerts when a metric stops while the host stays online, and closes when it returns', async () => {
        const { user, hostId } = await setup();
        const rule = (await api(user).post('alert-rules', cpuRule({
            threshold: 95, no_data_minutes: 10
        }))).body;
        expect(rule.no_data_minutes).toBe(10);

        await onlineHostWithMetric(hostId, 30);

        expect(await checkNoData()).toMatchObject({ opened: 1 });
        expect(await checkNoData()).toMatchObject({ opened: 0 });

        const alerts = await alertsFor(hostId);
        expect(alerts).toHaveLength(1);
        expect(alerts[0]).toMatchObject({ kind: 'no_data', metric_name: 'cpu_usage', resolved_at: null });

        const listed = (await api(user).get('alert-rules')).body.find(r => r.id === rule.id);
        expect(listed.firing).toHaveLength(1);

        const history = (await api(user).get('alerts/history')).body.alerts;
        expect(history[0].kind).toBe('no_data');

        await onlineHostWithMetric(hostId, 0);
        expect(await checkNoData()).toMatchObject({ resumed: 1 });
        expect((await alertsFor(hostId))[0].resolved_at).not.toBeNull();

        expect((await outbox()).map(r => r.event.type))
            .toEqual(['HOST_METRIC_NO_DATA', 'HOST_METRIC_DATA_RESUMED']);
    });

    test('silently closes an open no-data alert when its host goes offline', async () => {
        const { user, hostId } = await setup();

        await api(user).post('alert-rules', cpuRule({
            threshold: 95,
            no_data_minutes: 10
        }));

        await onlineHostWithMetric(hostId, 30);
        expect(await checkNoData()).toMatchObject({ opened: 1 });

        await pool.query(
            "UPDATE hosts SET last_seen_at = NOW() - INTERVAL '1 hour' WHERE id = $1",
            [hostId]
        );

        expect(await checkNoData()).toMatchObject({ cleared: 1 });

        const alerts = await alertsFor(hostId);
        expect(alerts).toHaveLength(1);
        expect(alerts[0].resolved_at).not.toBeNull();

        expect((await outbox()).map(row => row.event.type))
            .toEqual(['HOST_METRIC_NO_DATA']);
    });
    test('a host that is offline, or never sent the metric, does not raise it', async () => {
        const { user, hostId } = await setup();
        await api(user).post('alert-rules', cpuRule({ threshold: 95, no_data_minutes: 10 }));

        // Never reported cpu_usage.
        await pool.query('UPDATE hosts SET last_seen_at = NOW() WHERE id = $1', [hostId]);
        expect(await checkNoData()).toMatchObject({ opened: 0 });

        // Reported long ago, but the whole host went quiet.
        await onlineHostWithMetric(hostId, 60);
        await pool.query("UPDATE hosts SET last_seen_at = NOW() - INTERVAL '1 hour' WHERE id = $1", [hostId]);
        expect(await checkNoData()).toMatchObject({ opened: 0 });
        expect(await alertsFor(hostId)).toHaveLength(0);
    });

    test('is muted by maintenance windows, and its recovery too', async () => {
        const { user, hostId } = await setup();
        await api(user).post('alert-rules', cpuRule({ threshold: 95, no_data_minutes: 10 }));
        await pool.query(
            `INSERT INTO maintenance_windows (user_id, monitor_id, reason, starts_at, ends_at)
             VALUES ($1, NULL, 'test', NOW() - INTERVAL '1 hour', NOW() + INTERVAL '1 hour')`,
            [user.id]
        );

        await onlineHostWithMetric(hostId, 30);
        await checkNoData();
        await onlineHostWithMetric(hostId, 0);
        await checkNoData();

        expect((await outbox()).map(r => r.status)).toEqual(['suppressed', 'suppressed']);
    });

    test('removing the limit, disabling or deleting the rule closes the open alert', async () => {
        const { user, hostId } = await setup();
        const rule = (await api(user).post('alert-rules', cpuRule({ threshold: 95, no_data_minutes: 10 }))).body;

        await onlineHostWithMetric(hostId, 30);
        await checkNoData();

        await api(user).put(`alert-rules/${rule.id}`, { no_data_minutes: null });
        expect(await checkNoData()).toMatchObject({ cleared: 1 });
        expect((await alertsFor(hostId))[0].resolved_at).not.toBeNull();

        await api(user).put(`alert-rules/${rule.id}`, { no_data_minutes: 10 });
        await checkNoData();
        expect((await alertsFor(hostId)).filter(a => !a.resolved_at)).toHaveLength(1);

        await request(app).delete(`/api/alert-rules/${rule.id}`).set(authHeader(user.token));
        expect((await alertsFor(hostId)).filter(a => !a.resolved_at)).toHaveLength(0);
    });

    test('retention never deletes an open no-data alert', async () => {
        const { user, hostId } = await setup();
        await api(user).post('alert-rules', cpuRule({ threshold: 95, no_data_minutes: 10 }));
        await onlineHostWithMetric(hostId, 30);
        await checkNoData();
        await pool.query("UPDATE alerts SET timestamp = NOW() - INTERVAL '400 days' WHERE host_id = $1", [hostId]);

        await cleanupAlerts({ alertRetentionDays: 90 });

        expect(await alertsFor(hostId)).toHaveLength(1);
    });

    test('is validated and is a host-rule setting', async () => {
        const { user } = await setup();

        expect((await api(user).post('alert-rules', cpuRule({ no_data_minutes: 0 }))).status).toBe(400);
        expect((await api(user).post('alert-rules', cpuRule({ no_data_minutes: 5000 }))).status).toBe(400);
    });
});
