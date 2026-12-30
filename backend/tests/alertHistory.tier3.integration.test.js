const { pool, resetDb, createUser, request, app, authHeader } = require('./helpers');
const { csvCell } = require('../src/utils/alertCsv');

async function setup(name = 'web-1') {
    const user = await createUser();
    const host = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name });

    return { user, hostId: host.body.id };
}

async function addAlert(hostId, { metric = 'cpu_usage', ruleId = null } = {}) {
    const result = await pool.query(
        `INSERT INTO alerts
            (metric_name, metric_value, average_value, severity, host_id, rule_id)
         VALUES ($1, 90, 80, 'warning', $2, $3)
         RETURNING id`,
        [metric, hostId, ruleId]
    );

    return result.rows[0].id;
}

async function addRule(userId, threshold = 80) {
    const result = await pool.query(
        `INSERT INTO alert_rules (user_id, metric_name, operator, threshold)
         VALUES ($1, 'cpu_usage', '>', $2)
         RETURNING id`,
        [userId, threshold]
    );

    return result.rows[0].id;
}

const get = (user, url) => request(app).get(url).set(authHeader(user.token));
const post = (user, url, body) =>
    request(app).post(url).set(authHeader(user.token)).send(body);

const userId = async (hostId) =>
    (await pool.query('SELECT user_id FROM hosts WHERE id = $1', [hostId]))
        .rows[0].user_id;

beforeEach(async () => {
    await resetDb();
});

afterAll(async () => {
    await pool.end();
});

describe('acknowledgement notes and undo', () => {
    test('saves the note, shows it in the timeline and removes it on undo', async () => {
        const { user, hostId } = await setup();
        const id = await addAlert(hostId);

        const ack = await post(user, `/api/alerts/${id}/acknowledge`, { note: '  looking  ' });
        expect(ack.body.ack_note).toBe('looking');

        const undo = await post(user, '/api/alerts/acknowledge/undo', { ids: [id] });
        expect(undo.body.ids).toEqual([id]);

        const history = await get(user, '/api/alerts/history');
        expect(history.body.alerts[0]).toMatchObject({
            acknowledged_at: null,
            ack_note: null
        });

        const events = await get(user, `/api/alerts/${id}/events`);
        expect(events.body.events.map(e => [e.type, e.note])).toEqual([
            ['trigger', null],
            ['acknowledge', 'looking'],
            ['unacknowledge', null]
        ]);
    });

    test('bulk acknowledgement applies the note', async () => {
        const { user, hostId } = await setup();
        const ids = [await addAlert(hostId), await addAlert(hostId)];

        const response = await post(user, '/api/alerts/acknowledge/bulk', {
            ids, note: 'deploy'
        });

        expect(response.body.alerts.map(a => a.ack_note)).toEqual(['deploy', 'deploy']);
    });

    test('rejects a note that is too long or not text', async () => {
        const { user, hostId } = await setup();
        const id = await addAlert(hostId);

        for (const note of ['x'.repeat(501), 5]) {
            const response = await post(user, `/api/alerts/${id}/acknowledge`, { note });
            expect(response.status).toBe(400);
        }
    });

    test('cannot undo another user\u2019s acknowledgement', async () => {
        const { user, hostId } = await setup();
        const other = await createUser();
        const id = await addAlert(hostId);
        await post(user, `/api/alerts/${id}/acknowledge`);

        const response = await post(other, '/api/alerts/acknowledge/undo', { ids: [id] });

        expect(response.body.ids).toEqual([]);
    });

    test('a team member cannot undo the owner acknowledgement', async () => {
        const { user, hostId } = await setup();
        const ownerAuth = authHeader(user.token);
        const id = await addAlert(hostId);

        await request(app).post('/api/account/team').set(ownerAuth)
            .send({
                email: 'alert-team-member@test.dev',
                role: 'editor',
                password: 'member-pass-1',
                current_password: 'password123'
            });

        const login = await request(app).post('/api/auth/login')
            .send({
                email: 'alert-team-member@test.dev',
                password: 'member-pass-1'
            });

        expect(login.status).toBe(200);

        const memberAuth = authHeader(login.body.token);

        const acknowledged = await request(app)
            .post(`/api/alerts/${id}/acknowledge`)
            .set(ownerAuth);

        expect(acknowledged.status).toBe(200);

        const memberUndo = await request(app)
            .post('/api/alerts/acknowledge/undo')
            .set(memberAuth)
            .send({ ids: [id] });

        expect(memberUndo.body.ids).toEqual([]);

        const ownerUndo = await request(app)
            .post('/api/alerts/acknowledge/undo')
            .set(ownerAuth)
            .send({ ids: [id] });

        expect(ownerUndo.body.ids).toEqual([id]);
    });
    test('an escalation clears the note without recording an undo', async () => {
        const { user, hostId } = await setup();
        const id = await addAlert(hostId);
        await post(user, `/api/alerts/${id}/acknowledge`, { note: 'ok' });

        await pool.query(
            `UPDATE alerts SET severity = 'critical', acknowledged_at = NULL,
                    acknowledged_by = NULL WHERE id = $1`,
            [id]
        );

        const events = await get(user, `/api/alerts/${id}/events`);
        expect(events.body.events.map(e => e.type))
            .toEqual(['trigger', 'acknowledge', 'escalate']);
        const row = await pool.query('SELECT ack_note FROM alerts WHERE id = $1', [id]);
        expect(row.rows[0].ack_note).toBeNull();
    });
});

describe('GET /api/alerts/:id/details', () => {
    test('shows the rule as it was, the samples and the deliveries', async () => {
        const { user, hostId } = await setup();
        const owner = await userId(hostId);
        const ruleId = await addRule(owner);
        const id = await addAlert(hostId, { ruleId });

        await pool.query('UPDATE alert_rules SET threshold = 95 WHERE id = $1', [ruleId]);
        await pool.query(
            `INSERT INTO metric_observations
                (host_id, sample_id, metric_name, value, collected_at)
             VALUES ($1, gen_random_uuid(), 'cpu_usage', 91, NOW())`,
            [hostId]
        );
        await pool.query(
            `INSERT INTO alert_notification_outbox
                (user_id, group_key, event, status, last_error, alert_id)
             VALUES ($1, 'k', '{"type":"HOST_METRIC_ALERT"}', 'failed', 'HTTP 500', $2)`,
            [owner, id]
        );

        const response = await get(user, `/api/alerts/${id}/details`);

        expect(response.status).toBe(200);
        expect(response.body.rule_source).toBe('snapshot');
        expect(response.body.rule.threshold).toBe(80);
        expect(response.body.rule.user_id).toBeUndefined();
        expect(response.body.chart.points.map(p => p.v)).toEqual([91]);
        expect(response.body.delivery_tracked).toBe(true);
        expect(response.body.deliveries[0]).toMatchObject({
            status: 'failed', last_error: 'HTTP 500', type: 'HOST_METRIC_ALERT'
        });
    });

    test('says when delivery is not tracked and there is no chart', async () => {
        const { user, hostId } = await setup();
        const id = await addAlert(hostId, { metric: 'host_offline' });

        const response = await get(user, `/api/alerts/${id}/details`);

        expect(response.body).toMatchObject({
            chart: null, rule: null, delivery_tracked: false
        });
    });

    test.each(['apm_p95_ms', 'apm_error_rate', 'apm_throughput_drop', 'process_cpu'])(
        'builds a %s chart',
        async (metric) => {
            const { user, hostId } = await setup();
            const id = await addAlert(hostId, { metric });

            const response = await get(user, `/api/alerts/${id}/details`);

            expect(response.status).toBe(200);
            expect(response.body.chart.points).toEqual([]);
        }
    );

    test('is not available for another user\u2019s alert', async () => {
        const { hostId } = await setup();
        const other = await createUser();
        const id = await addAlert(hostId);

        expect((await get(other, `/api/alerts/${id}/details`)).status).toBe(404);
        expect((await get(other, '/api/alerts/abc/details')).status).toBe(400);
    });
});

describe('GET /api/alerts/history/export', () => {
    test('exports only what the filters match, for this user', async () => {
        const { user, hostId } = await setup('=cmd');
        const other = await setup('other');
        await addAlert(hostId);
        await addAlert(hostId, { metric: 'memory_usage' });
        await addAlert(other.hostId);

        const response = await get(
            user,
            '/api/alerts/history/export?metric=cpu_usage&range=24h&sort=severity'
        );

        expect(response.status).toBe(200);
        expect(response.headers['content-type']).toContain('text/csv');
        expect(response.headers['x-export-truncated']).toBe('false');
        const lines = response.text.trim().split('\r\n');
        expect(lines).toHaveLength(2);
        expect(lines[1]).toContain("'=cmd");
        expect(lines[1]).toContain('cpu_usage');
    });

    test('rejects invalid filters', async () => {
        const { user } = await setup();

        const response = await get(user, '/api/alerts/history/export?severity=bad');

        expect(response.status).toBe(400);
    });

    test('quotes commas and quotes, and leaves numbers alone', () => {
        expect(csvCell('a,"b"')).toBe('"a,""b"""');
        expect(csvCell(-5)).toBe('-5');
        expect(csvCell(null)).toBe('');
    });
});

describe('acknowledging a resolved alert', () => {
    test('single and bulk acknowledgement both leave a resolved alert alone', async () => {
        const { user, hostId } = await setup();
        const openId = await addAlert(hostId);
        const resolvedId = await addAlert(hostId);

        await pool.query(
            'UPDATE alerts SET resolved_at = NOW() WHERE id = $1',
            [resolvedId]
        );

        // Single: rejected with 409, and nothing is written.
        const single = await post(user, `/api/alerts/${resolvedId}/acknowledge`, {});

        expect(single.status).toBe(409);

        // Bulk: the resolved alert is skipped, the open one is acknowledged.
        const bulk = await post(user, '/api/alerts/acknowledge/bulk', {
            ids: [openId, resolvedId]
        });

        expect(bulk.status).toBe(200);
        expect(bulk.body.acknowledgedCount).toBe(1);
        expect(bulk.body.skippedCount).toBe(1);

        const row = await pool.query(
            'SELECT acknowledged_at FROM alerts WHERE id = $1',
            [resolvedId]
        );

        expect(row.rows[0].acknowledged_at).toBeNull();
    });

    test('a single acknowledgement of an open alert still works', async () => {
        const { user, hostId } = await setup();
        const id = await addAlert(hostId);

        const response = await post(user, `/api/alerts/${id}/acknowledge`, {});

        expect(response.status).toBe(200);
        expect(response.body.acknowledged_at).not.toBeNull();
    });

    test('another user\u2019s alert is still a 404', async () => {
        const { hostId } = await setup();
        const other = await createUser();
        const id = await addAlert(hostId);

        const response = await post(other, `/api/alerts/${id}/acknowledge`, {});

        expect(response.status).toBe(404);
    });
});

describe('GET /api/alerts/:id/details returns the alert itself', () => {
    test('so a link to one alert can open it without the list', async () => {
        const { user, hostId } = await setup('link-host');
        const id = await addAlert(hostId);

        const response = await get(user, `/api/alerts/${id}/details`);

        expect(response.status).toBe(200);
        expect(response.body.alert).toMatchObject({
            id,
            host_name: 'link-host',
            metric_name: 'cpu_usage',
            severity: 'Warning',
            status: 'active'
        });
    });
});
describe('text search', () => {
    const search = (user, text, extra = '') =>
        get(user, `/api/alerts/history?search=${encodeURIComponent(text)}${extra}`);

    async function twoHosts() {
        const user = await createUser();
        const register = async (name) =>
            (await request(app)
                .post('/api/hosts/register')
                .set(authHeader(user.token))
                .send({ name })).body.id;

        return { user, web: await register('web-1'), db: await register('db-1') };
    }

    test('finds alerts by host name, ignoring case', async () => {
        const { user, web, db } = await twoHosts();
        const webAlert = await addAlert(web);

        await addAlert(db);

        const response = await search(user, 'WEB');

        expect(response.status).toBe(200);
        expect(response.body.alerts.map((a) => a.id)).toEqual([webAlert]);
        expect(response.body.total).toBe(1);
    });

    test('finds a metric from words, and a route, process or note', async () => {
        const { user, web } = await twoHosts();
        const memory = await addAlert(web, { metric: 'memory_usage' });
        const route = await addAlert(web);
        const process = await addAlert(web);
        const note = await addAlert(web);

        await pool.query("UPDATE alerts SET route = '/api/orders' WHERE id = $1", [route]);
        await pool.query("UPDATE alerts SET process_name = 'nginx' WHERE id = $1", [process]);
        await pool.query("UPDATE alerts SET ack_note = 'disk replaced' WHERE id = $1", [note]);

        const ids = async (text) =>
            (await search(user, text)).body.alerts.map((a) => a.id);

        expect(await ids('memory usage')).toEqual([memory]);
        expect(await ids('orders')).toEqual([route]);
        expect(await ids('NGINX')).toEqual([process]);
        expect(await ids('replaced')).toEqual([note]);
    });

    test('% and _ are searched for literally, not as wildcards', async () => {
        const { user, web } = await twoHosts();

        await addAlert(web, { metric: 'cpu_usage' });
        await addAlert(web, { metric: 'memory_usage' });

        expect((await search(user, '%')).body.total).toBe(0);
        expect((await search(user, 'cpu_usage')).body.total).toBe(1);
        // "cpuXusage" would match if _ were a wildcard.
        expect((await search(user, 'cpuXusage')).body.total).toBe(0);
    });

    test('narrows the list, total and summary counts', async () => {
        const { user, web, db } = await twoHosts();

        await addAlert(web);
        await addAlert(db);

        const response = await search(user, 'web');

        expect(response.body.total).toBe(1);
        expect(response.body.counts.total).toBe(1);
    });

    test('never matches another user’s alerts', async () => {
        const { user } = await twoHosts();
        const { hostId } = await setup('web-1');

        await addAlert(hostId);

        expect((await search(user, 'web')).body.total).toBe(0);
    });

    test('combines with other filters and works across pages', async () => {
        const { user, web, db } = await twoHosts();

        for (let i = 0; i < 3; i += 1) await addAlert(web);
        await addAlert(db);

        const first = await search(user, 'web', '&limit=2');

        expect(first.body.alerts).toHaveLength(2);
        expect(first.body.next_cursor).not.toBeNull();

        const second = await search(
            user, 'web', `&limit=2&cursor=${encodeURIComponent(first.body.next_cursor)}`
        );

        expect(second.body.alerts).toHaveLength(1);
        expect(second.body.next_cursor).toBeNull();
    });

    test('is applied to the CSV export too', async () => {
        const { user, web, db } = await twoHosts();

        await addAlert(web);
        await addAlert(db);

        const response = await get(user, '/api/alerts/history/export?search=db-1');
        const lines = response.text.trim().split('\r\n');

        expect(lines).toHaveLength(2);
        expect(lines[1]).toContain('db-1');
    });

    test('rejects text that is too long or given twice, and ignores blank text', async () => {
        const { user, web } = await twoHosts();

        await addAlert(web);

        expect((await search(user, 'x'.repeat(101))).status).toBe(400);
        expect((await get(user, '/api/alerts/history?search=a&search=b')).status).toBe(400);
        expect((await search(user, '   ')).body.total).toBe(1);
    });
});
