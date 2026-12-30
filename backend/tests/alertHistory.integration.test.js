const { pool, resetDb, createUser, request, app, authHeader } = require('./helpers');

async function registerHost(user, name) {
    const response = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name });

    expect(response.status).toBe(201);

    return response.body.id;
}

let tick = 0;

// Inserts alerts newest-last so ids and timestamps both increase.
async function addAlert(hostId, overrides = {}) {
    tick += 1;

    const alert = {
        metric_name: 'cpu_usage',
        severity: 'Warning',
        value: 90,
        threshold: 80,
        resolved: false,
        ...overrides
    };

    const result = await pool.query(
        `INSERT INTO alerts
            (metric_name, metric_value, average_value, severity, host_id,
             timestamp, resolved_at)
         VALUES ($1, $2, $3, $4, $5,
                 NOW() - ($6::int * INTERVAL '1 minute'),
                 CASE WHEN $7::boolean THEN NOW() ELSE NULL END)
         RETURNING id`,
        [
            alert.metric_name,
            alert.value,
            alert.threshold,
            alert.severity,
            hostId,
            1000 - tick,
            alert.resolved
        ]
    );

    return result.rows[0].id;
}

const history = (user, query = '') =>
    request(app)
        .get(`/api/alerts/history${query}`)
        .set(authHeader(user.token));

beforeEach(async () => {
    tick = 0;
    await resetDb();
});

afterAll(async () => {
    await pool.end();
});

describe('GET /api/alerts/history', () => {
    test('requires authentication', async () => {
        const response = await request(app).get('/api/alerts/history');

        expect(response.status).toBe(401);
    });

    test('returns a page with the total, so more than 20 alerts can be reached', async () => {
        const user = await createUser();
        const hostId = await registerHost(user, 'web-1');

        for (let i = 0; i < 45; i += 1) {
            await addAlert(hostId);
        }

        const first = await history(user);

        expect(first.status).toBe(200);
        expect(first.body.alerts).toHaveLength(20);
        expect(first.body.total).toBe(45);
        expect(first.body.limit).toBe(20);

        const second = await history(user, `?cursor=${first.body.next_cursor}`);
        const third = await history(user, `?cursor=${second.body.next_cursor}`);

        expect(third.body.alerts).toHaveLength(5);
        expect(third.body.next_cursor).toBeNull();

        // Newest first, and pages do not overlap.
        const ids = [
            ...first.body.alerts,
            ...second.body.alerts,
            ...third.body.alerts
        ].map((alert) => alert.id);

        expect(new Set(ids).size).toBe(45);
        expect(ids).toEqual([...ids].sort((a, b) => b - a));
    });

    test('a new alert does not shift the next page', async () => {
        const user = await createUser();
        const hostId = await registerHost(user, 'web');
        const ids = [];

        for (let i = 0; i < 5; i += 1) {
            ids.push(await addAlert(hostId));
        }

        const first = await history(user, '?limit=2');

        await addAlert(hostId);

        const second = await history(user, `?limit=2&cursor=${first.body.next_cursor}`);

        expect(first.body.alerts.map((alert) => alert.id)).toEqual([ids[4], ids[3]]);
        expect(second.body.alerts.map((alert) => alert.id)).toEqual([ids[2], ids[1]]);
    });

    test('alerts that share a timestamp are split across pages by id', async () => {
        const user = await createUser();
        const hostId = await registerHost(user, 'web');

        await pool.query(
            `INSERT INTO alerts (metric_name, severity, host_id, timestamp)
             SELECT 'cpu_usage', 'warning', $1, '2026-12-01 10:00:00.123456+00'
             FROM generate_series(1, 5)`,
            [hostId]
        );

        const seen = [];
        let query = '?limit=2';

        while (query) {
            const { body } = await history(user, query);

            seen.push(...body.alerts.map((alert) => alert.id));
            query = body.next_cursor && `?limit=2&cursor=${body.next_cursor}`;
        }

        expect(seen).toHaveLength(5);
        expect(new Set(seen).size).toBe(5);
    });

    test('sorts alerts oldest first', async () => {
        const user = await createUser();
        const hostId = await registerHost(user, 'sort-oldest');

        const newerId = await addAlert(hostId);
        const olderId = await addAlert(hostId);

        await pool.query(
            `UPDATE alerts SET timestamp = CASE
                WHEN id = $1 THEN NOW() - INTERVAL '1 hour'
                WHEN id = $2 THEN NOW() - INTERVAL '2 hours'
             END WHERE id IN ($1, $2)`,
            [newerId, olderId]
        );

        const response = await history(user, '?sort=oldest');

        expect(response.status).toBe(200);
        expect(response.body.alerts.slice(0, 2).map((a) => a.id))
            .toEqual([olderId, newerId]);
    });

    test('sorts alerts by severity, then newest first', async () => {
        const user = await createUser();
        const hostId = await registerHost(user, 'sort-severity');

        const warningId = await addAlert(hostId, { severity: 'Warning' });
        const criticalId = await addAlert(hostId, { severity: 'Critical' });
        const infoId = await addAlert(hostId, { severity: 'Info' });

        const response = await history(user, '?sort=severity');

        expect(response.status).toBe(200);
        expect(response.body.alerts.slice(0, 3).map((a) => a.id))
            .toEqual([criticalId, warningId, infoId]);
    });

    test('sorts longest-open alerts first and preserves order across pages', async () => {
        const user = await createUser();
        const hostId = await registerHost(user, 'sort-longest-open');

        const oldestOpenId = await addAlert(hostId);
        const newerOpenId = await addAlert(hostId);
        const resolvedId = await addAlert(hostId, { resolved: true });

        await pool.query(
            `UPDATE alerts SET timestamp = CASE
                WHEN id = $1 THEN NOW() - INTERVAL '2 hours'
                WHEN id = $2 THEN NOW() - INTERVAL '1 hour'
                WHEN id = $3 THEN NOW() - INTERVAL '3 hours'
             END WHERE id IN ($1, $2, $3)`,
            [oldestOpenId, newerOpenId, resolvedId]
        );

        const first = await history(user, '?sort=longest_open&limit=2');

        expect(first.status).toBe(200);
        expect(first.body.alerts.map((a) => a.id))
            .toEqual([oldestOpenId, newerOpenId]);
        expect(first.body.next_cursor).toBeTruthy();

        const second = await history(
            user,
            `?sort=longest_open&limit=2&cursor=${first.body.next_cursor}`
        );

        expect(second.status).toBe(200);
        expect(second.body.alerts.map((a) => a.id)).toEqual([resolvedId]);
        expect(second.body.next_cursor).toBeNull();
    });
    test('filters alerts by relative and custom time ranges', async () => {
        const user = await createUser();
        const hostId = await registerHost(user, 'time-range');

        const recentId = await addAlert(hostId);
        const oldId = await addAlert(hostId);
        const veryOldId = await addAlert(hostId);

        await pool.query(
            `UPDATE alerts SET timestamp = CASE
                WHEN id = $1 THEN NOW() - INTERVAL '30 minutes'
                WHEN id = $2 THEN NOW() - INTERVAL '2 hours'
                WHEN id = $3 THEN NOW() - INTERVAL '2 days'
             END WHERE id IN ($1, $2, $3)`,
            [recentId, oldId, veryOldId]
        );

        const oneHour = await history(user, '?range=1h');
        expect(oneHour.status).toBe(200);
        expect(oneHour.body.alerts.map((a) => a.id)).toContain(recentId);
        expect(oneHour.body.alerts.map((a) => a.id)).not.toContain(oldId);

        const sevenDays = await history(user, '?range=7d');
        expect(sevenDays.status).toBe(200);
        expect(sevenDays.body.alerts.map((a) => a.id))
            .toEqual(expect.arrayContaining([recentId, oldId, veryOldId]));

        const from = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
        const to = new Date(Date.now() - 60 * 60 * 1000).toISOString();
        const custom = await history(
            user,
            `?range=custom&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
        );

        expect(custom.status).toBe(200);
        expect(custom.body.alerts.map((a) => a.id)).toContain(oldId);
        expect(custom.body.alerts.map((a) => a.id)).not.toContain(recentId);
    });

    test('rejects invalid custom ranges and cursor sort mismatches', async () => {
        const user = await createUser();
        const hostId = await registerHost(user, 'invalid-range');

        for (let i = 0; i < 3; i += 1) {
            await addAlert(hostId);
        }

        const missingDates = await history(user, '?range=custom');
        expect(missingDates.status).toBe(400);

        const reversedDates = await history(
            user,
            '?range=custom&from=2026-12-10T12:00:00Z&to=2026-12-10T10:00:00Z'
        );
        expect(reversedDates.status).toBe(400);

        const firstPage = await history(user, '?limit=1&sort=newest');
        expect(firstPage.status).toBe(200);
        expect(firstPage.body.next_cursor).toBeTruthy();

        const mismatch = await history(
            user,
            `?sort=oldest&cursor=${encodeURIComponent(firstPage.body.next_cursor)}`
        );
        expect(mismatch.status).toBe(400);
    });
    test('stores severity lowercase and rejects unknown values', async () => {
        const user = await createUser();
        const hostId = await registerHost(user, 'web');
        const id = await addAlert(hostId, { severity: 'Critical' });

        const stored = await pool.query('SELECT severity FROM alerts WHERE id = $1', [id]);

        expect(stored.rows[0].severity).toBe('critical');
        expect((await history(user)).body.alerts[0].severity).toBe('Critical');
        await expect(addAlert(hostId, { severity: 'urgent' }))
            .rejects.toThrow('alerts_severity_check');
    });

    test('keeps a timeline of trigger, escalation, acknowledgement and resolution', async () => {
        const user = await createUser();
        const other = await createUser();
        const hostId = await registerHost(user, 'web');
        const id = await addAlert(hostId);
        const events = (who) => request(app)
            .get(`/api/alerts/${id}/events`)
            .set(authHeader(who.token));
        const version = async () => (await request(app)
            .get('/api/alerts/history/version')
            .set(authHeader(user.token))).body.version;

        const before = await version();

        await pool.query(
            "UPDATE alerts SET severity = 'Critical', metric_value = 97 WHERE id = $1",
            [id]
        );
        await request(app)
            .post(`/api/alerts/${id}/acknowledge`)
            .set(authHeader(user.token));
        await pool.query('UPDATE alerts SET resolved_at = NOW() WHERE id = $1', [id]);

        const response = await events(user);

        expect(response.body.events.map((event) => [event.type, event.severity])).toEqual([
            ['trigger', 'Warning'],
            ['escalate', 'Critical'],
            ['acknowledge', 'Critical'],
            ['resolve', 'Critical']
        ]);
        expect(response.body.events[0].value).toBe(90);
        expect(response.body.events[2].user_email).toBe(user.email);
        expect((await history(user)).body.alerts[0].escalated_at).not.toBeNull();
        expect(await version()).not.toBe(before);
        expect((await events(other)).status).toBe(404);
    });

    test('includes the host name on every alert', async () => {
        const user = await createUser();
        const hostId = await registerHost(user, 'db-primary');

        await addAlert(hostId);

        const response = await history(user);

        expect(response.body.alerts[0]).toMatchObject({
            host_id: hostId,
            host_name: 'db-primary',
            status: 'active'
        });
    });

    test('filters by host, metric, status and severity, and combines filters', async () => {
        const user = await createUser();
        const web = await registerHost(user, 'web');
        const db = await registerHost(user, 'db');

        await addAlert(web, { metric_name: 'cpu_usage', severity: 'Critical' });
        await addAlert(web, { metric_name: 'cpu_usage', severity: 'Warning', resolved: true });
        await addAlert(web, { metric_name: 'memory_usage', severity: 'Info' });
        await addAlert(db, { metric_name: 'cpu_usage', severity: 'Critical', resolved: true });

        expect((await history(user, `?host_id=${db}`)).body.total).toBe(1);
        expect((await history(user, '?metric=memory_usage')).body.total).toBe(1);
        expect((await history(user, '?status=active')).body.total).toBe(2);
        expect((await history(user, '?status=resolved')).body.total).toBe(2);
        expect((await history(user, '?severity=critical')).body.total).toBe(2);
        expect((await history(user, '?severity=info')).body.total).toBe(1);

        const combined = await history(
            user,
            `?host_id=${web}&metric=cpu_usage&status=active`
        );

        expect(combined.body.total).toBe(1);
        expect(combined.body.alerts[0].severity).toBe('Critical');
    });

    test('summary counts ignore the status and severity filters but follow host and metric', async () => {
        const user = await createUser();
        const web = await registerHost(user, 'web');
        const db = await registerHost(user, 'db');

        await addAlert(web, { severity: 'Critical' });
        await addAlert(web, { severity: 'Warning', resolved: true });
        await addAlert(db, { severity: 'Warning' });
        await addAlert(web, { severity: 'Info', resolved: true });

        const all = await history(user, '?status=resolved');

        expect(all.body.total).toBe(2);
        expect(all.body.counts).toEqual({ total: 4, active: 2, resolved: 2, warning: 2, critical: 1, info: 1 });

        const onlyDb = await history(user, `?host_id=${db}`);

        expect(onlyDb.body.counts).toEqual({ total: 1, active: 1, resolved: 0, warning: 1, critical: 0, info: 0 });
    });

    test('summary counts follow the time range, kind and acknowledgement filters', async () => {
        const user = await createUser();
        const web = await registerHost(user, 'web');

        const recent = await addAlert(web, { severity: 'Critical' });
        const old = await addAlert(web, { severity: 'Warning' });

        await pool.query(
            "UPDATE alerts SET timestamp = NOW() - INTERVAL '2 days' WHERE id = $1",
            [old]
        );
        await pool.query(
            'UPDATE alerts SET timestamp = NOW(), acknowledged_at = NOW() WHERE id = $1',
            [recent]
        );

        const countFor = async (query) =>
            (await history(user, query)).body.counts.total;

        expect(await countFor('?range=1h')).toBe(1);
        expect(await countFor('?kind=apm')).toBe(0);
        expect(await countFor('?acknowledgement=unacknowledged')).toBe(1);
        // Status and severity still leave the cards alone.
        expect(await countFor('?range=all&severity=critical')).toBe(2);
    });

    test('folds host recovery into the offline alert', async () => {
        const user = await createUser();
        const web = await registerHost(user, 'web');

        await addAlert(web, {
            metric_name: 'host_offline', severity: 'Critical', resolved: true
        });
        await addAlert(web, {
            metric_name: 'host_recovered', severity: 'Info', resolved: true
        });

        const response = await history(user);

        expect(response.body.total).toBe(1);
        expect(response.body.alerts.map((alert) => alert.metric_name))
            .toEqual(['host_offline']);
        expect(response.body.counts).toEqual(
            { total: 1, active: 0, resolved: 1, warning: 0, critical: 1, info: 0 }
        );

        const filters = await request(app)
            .get('/api/alerts/history/filters')
            .set(authHeader(user.token));

        expect(filters.body.metrics).toEqual(['host_offline']);
    });

    test('filters alerts by all five kinds', async () => {
        const user = await createUser();
        const hostId = await registerHost(user, 'kind-host');

        await addAlert(hostId, { metric_name: 'cpu_usage' });

        const noDataId = await addAlert(hostId, { metric_name: 'network_in' });
        await pool.query(
            `UPDATE alerts SET kind = 'no_data' WHERE id = $1`,
            [noDataId]
        );

        await addAlert(hostId, { metric_name: 'apm_p95_ms' });
        await addAlert(hostId, { metric_name: 'process_cpu' });
        await addAlert(hostId, { metric_name: 'host_offline' });

        const cases = [
            ['threshold', 'cpu_usage'],
            ['no_data', 'network_in'],
            ['apm', 'apm_p95_ms'],
            ['process', 'process_cpu'],
            ['host_offline', 'host_offline']
        ];

        for (const [kind, metricName] of cases) {
            const response = await history(user, `?kind=${kind}`);

            expect(response.status).toBe(200);
            expect(response.body.total).toBe(1);
            expect(response.body.alerts.map(alert => alert.metric_name))
                .toEqual([metricName]);
        }
    });

    test('filters acknowledged and unacknowledged alerts', async () => {
        const user = await createUser();
        const hostId = await registerHost(user, 'ack-filter-host');

        const acknowledgedId = await addAlert(hostId, {
            metric_name: 'cpu_usage'
        });
        await addAlert(hostId, { metric_name: 'memory_usage' });

        await pool.query(
            `UPDATE alerts
             SET acknowledged_at = NOW(), acknowledged_by = $2
             WHERE id = $1`,
            [acknowledgedId, user.id]
        );

        const acknowledged = await history(
            user,
            '?acknowledgement=acknowledged'
        );
        const unacknowledged = await history(
            user,
            '?acknowledgement=unacknowledged'
        );

        expect(acknowledged.status).toBe(200);
        expect(acknowledged.body.total).toBe(1);
        expect(acknowledged.body.alerts[0].metric_name).toBe('cpu_usage');

        expect(unacknowledged.status).toBe(200);
        expect(unacknowledged.body.total).toBe(1);
        expect(unacknowledged.body.alerts[0].metric_name).toBe('memory_usage');
    });

    test('filters typed rules and exposes only the current user rules', async () => {
        const user = await createUser();
        const otherUser = await createUser();
        const hostId = await registerHost(user, 'rule-filter-host');
        const otherHostId = await registerHost(otherUser, 'other-rule-host');

        const alertRuleResult = await pool.query(
            `INSERT INTO alert_rules
                (user_id, host_id, metric_name, operator, threshold)
             VALUES ($1, $2, 'cpu_usage', '>', 80)
             RETURNING id`,
            [user.id, hostId]
        );
        const alertRuleId = alertRuleResult.rows[0].id;

        const processRuleResult = await pool.query(
            `INSERT INTO watched_process_rules
                (user_id, host_id, process_name, metric_name, operator, threshold)
             VALUES ($1, $2, 'node', 'cpu', '>', 80)
             RETURNING id`,
            [user.id, hostId]
        );
        const processRuleId = processRuleResult.rows[0].id;

        const otherAlertRuleResult = await pool.query(
            `INSERT INTO alert_rules
                (user_id, host_id, metric_name, operator, threshold)
             VALUES ($1, $2, 'memory_usage', '>', 80)
             RETURNING id`,
            [otherUser.id, otherHostId]
        );
        const otherAlertRuleId = otherAlertRuleResult.rows[0].id;

        const otherProcessRuleResult = await pool.query(
            `INSERT INTO watched_process_rules
                (user_id, host_id, process_name, metric_name, operator, threshold)
             VALUES ($1, $2, 'python', 'memory_mb', '>', 500)
             RETURNING id`,
            [otherUser.id, otherHostId]
        );
        const otherProcessRuleId = otherProcessRuleResult.rows[0].id;

        const standardAlertId = await addAlert(hostId, {
            metric_name: 'cpu_usage'
        });
        const processAlertId = await addAlert(hostId, {
            metric_name: 'process_cpu'
        });

        await pool.query(
            `UPDATE alerts SET rule_id = $2 WHERE id = $1`,
            [standardAlertId, alertRuleId]
        );
        await pool.query(
            `UPDATE alerts SET rule_id = $2 WHERE id = $1`,
            [processAlertId, processRuleId]
        );

        const standardResponse = await history(
            user,
            `?rule=alert:${alertRuleId}`
        );
        const processResponse = await history(
            user,
            `?rule=process:${processRuleId}`
        );

        expect(standardResponse.status).toBe(200);
        expect(standardResponse.body.total).toBe(1);
        expect(standardResponse.body.alerts[0].metric_name).toBe('cpu_usage');

        expect(processResponse.status).toBe(200);
        expect(processResponse.body.total).toBe(1);
        expect(processResponse.body.alerts[0].metric_name).toBe('process_cpu');

        const foreignAlertResponse = await history(
            user,
            `?rule=alert:${otherAlertRuleId}`
        );
        const foreignProcessResponse = await history(
            user,
            `?rule=process:${otherProcessRuleId}`
        );

        expect(foreignAlertResponse.status).toBe(200);
        expect(foreignAlertResponse.body.total).toBe(0);
        expect(foreignProcessResponse.status).toBe(200);
        expect(foreignProcessResponse.body.total).toBe(0);

        const options = await request(app)
            .get('/api/alerts/history/filters')
            .set(authHeader(user.token));

        expect(options.status).toBe(200);
        expect(options.body.rules.map(rule => rule.value))
            .toEqual(expect.arrayContaining([
                `alert:${alertRuleId}`,
                `process:${processRuleId}`
            ]));
        expect(options.body.rules.map(rule => rule.value))
            .not.toContain(`alert:${otherAlertRuleId}`);
        expect(options.body.rules.map(rule => rule.value))
            .not.toContain(`process:${otherProcessRuleId}`);
    });
    test('says who acknowledged an alert', async () => {
        const user = await createUser();
        const web = await registerHost(user, 'web');
        const id = await addAlert(web);

        const acknowledged = await request(app)
            .post(`/api/alerts/${id}/acknowledge`)
            .set(authHeader(user.token));

        expect(acknowledged.body.acknowledged_by_email).toBe(user.email);
        expect((await history(user)).body.alerts[0].acknowledged_by_email)
            .toBe(user.email);
    });

    test('lists the hosts and metrics that have alerts, for the filter menus', async () => {
        const user = await createUser();
        const web = await registerHost(user, 'web');
        await registerHost(user, 'quiet-host');

        await addAlert(web, { metric_name: 'disk_usage' });
        await addAlert(web, { metric_name: 'cpu_usage' });

        const response = await request(app)
            .get('/api/alerts/history/filters')
            .set(authHeader(user.token));

        expect(response.status).toBe(200);
        expect(response.body.hosts).toEqual([{ id: web, name: 'web' }]);
        expect(response.body.metrics).toEqual(['cpu_usage', 'disk_usage']);

        // The polled list no longer carries them.
        expect((await history(user)).body).not.toHaveProperty('available');
    });

    test('never shows another user\'s alerts', async () => {
        const mine = await createUser();
        const theirs = await createUser();
        const myHost = await registerHost(mine, 'mine');
        const theirHost = await registerHost(theirs, 'theirs');

        await addAlert(myHost);
        await addAlert(theirHost);
        await addAlert(theirHost);

        const response = await history(mine);

        expect(response.body.total).toBe(1);
        expect(response.body.counts.total).toBe(1);

        const filters = await request(app)
            .get('/api/alerts/history/filters')
            .set(authHeader(mine.token));

        expect(filters.body.hosts).toHaveLength(1);

        const probe = await history(mine, `?host_id=${theirHost}`);

        expect(probe.body.total).toBe(0);
    });

    test.each([
        ['host_id=abc'],
        ['host_id=0'],
        ['host_id=2147483648'],
        ['host_id=1&host_id=2'],
        ['status=open'],
        ['severity=info,critical'],
        ['limit=0'],
        ['limit=101'],
        ['offset=20'],
        ['cursor=nonsense'],
        ['limit=1.5'],
        ['metric='],
        ['kind=invalid'],
        ['acknowledgement=pending'],
        ['rule=bogus:1'],
        ['rule=alert:0'],
        ['rule=alert:2147483648'],
        ['rule=process:2147483648'],
        ['rule=process:9007199254740992']
    ])('rejects invalid query %s', async (query) => {
        const user = await createUser();
        const response = await history(user, `?${query}`);

        expect(response.status).toBe(400);
        expect(response.body.error).toEqual(expect.any(String));
    });

    test('the plain alert list still returns an array for the dashboard', async () => {
        const user = await createUser();
        const hostId = await registerHost(user, 'web');

        await addAlert(hostId);

        const response = await request(app)
            .get(`/api/alerts?host_id=${hostId}`)
            .set(authHeader(user.token));

        expect(Array.isArray(response.body)).toBe(true);
        expect(response.body[0].host_name).toBe('web');
    });
});
