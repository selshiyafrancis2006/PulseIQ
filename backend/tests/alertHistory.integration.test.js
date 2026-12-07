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
        await addAlert(web, { metric_name: 'memory_usage', severity: 'Warning' });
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
        ['host_id=1&host_id=2'],
        ['status=open'],
        ['severity=info,critical'],
        ['limit=0'],
        ['limit=101'],
        ['offset=20'],
        ['cursor=nonsense'],
        ['limit=1.5'],
        ['metric=']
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
