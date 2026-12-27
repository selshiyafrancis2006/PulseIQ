// Maintenance tier 2: delayed process alerts, and maintenance shown on the
// public status page and on monitor data.
jest.mock('../src/services/notification.service', () => ({
    ...jest.requireActual('../src/services/notification.service'),
    notifyUser: jest.fn().mockResolvedValue([])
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
const { evaluateWatchedProcesses } =
    require('../src/services/processAlerting.service');

beforeEach(async () => {
    await resetDb();
    notifyUser.mockClear();
});

afterAll(async () => {
    await pool.end();
});

// Times are minutes relative to now (negative = past).
async function addWindow(userId, monitorId, fromMinutes, toMinutes, reason = null) {
    await pool.query(
        `INSERT INTO maintenance_windows
            (user_id, monitor_id, reason, starts_at, ends_at)
         VALUES ($1, $2, $3,
            NOW() + ($4 * INTERVAL '1 minute'),
            NOW() + ($5 * INTERVAL '1 minute'))`,
        [userId, monitorId, reason, fromMinutes, toMinutes]
    );
}

const endWindows = () => pool.query(
    `UPDATE maintenance_windows
     SET starts_at = NOW() - INTERVAL '1 hour',
         ends_at = NOW() - INTERVAL '1 second'`
);

describe('process alerts and maintenance', () => {
    async function setup() {
        const user = await createUser();
        const host = await request(app)
            .post('/api/hosts/register')
            .set(authHeader(user.token))
            .send({ name: 'maintenance-host' });

        const rule = await request(app)
            .post('/api/process-rules')
            .set(authHeader(user.token))
            .send({
                process_name: 'node',
                metric_name: 'cpu',
                operator: '>',
                threshold: 80
            });

        expect(rule.status).toBe(201);
        return { user, hostId: host.body.id };
    }

    const report = (hostId, cpu) => evaluateWatchedProcesses(hostId, [
        { pid: 42, name: 'node', cpu, memory_mb: 100 }
    ]);

    const sentTypes = () => notifyUser.mock.calls.map(call => call[1].type);

    test('sends a muted alert once, after the window ends', async () => {
        const { user, hostId } = await setup();
        await addWindow(user.id, null, -10, 10);

        await report(hostId, 95);
        await report(hostId, 95);
        expect(notifyUser).not.toHaveBeenCalled();

        await endWindows();
        await report(hostId, 96);
        await report(hostId, 97);

        expect(sentTypes()).toEqual(['PROCESS_ALERT']);
        expect(notifyUser.mock.calls[0][1].message)
            .toContain('started during a maintenance window');

        await report(hostId, 10);
        expect(sentTypes()).toEqual(['PROCESS_ALERT', 'PROCESS_RECOVERED']);
    });

    test('says nothing about a breach that began and ended in the window', async () => {
        const { user, hostId } = await setup();
        await addWindow(user.id, null, -10, 10);

        await report(hostId, 95);
        await report(hostId, 10);
        await endWindows();
        await report(hostId, 10);

        expect(notifyUser).not.toHaveBeenCalled();
    });

    test('sends no recovery for an alert that was never announced', async () => {
        const { user, hostId } = await setup();
        await addWindow(user.id, null, -10, 10);
        await report(hostId, 95);
        await endWindows();

        await report(hostId, 10);

        expect(notifyUser).not.toHaveBeenCalled();
    });

    test('does not send a delayed alert that was acknowledged', async () => {
        const { user, hostId } = await setup();
        await addWindow(user.id, null, -10, 10);
        await report(hostId, 95);
        await pool.query('UPDATE alerts SET acknowledged_at = NOW()');
        await endWindows();

        await report(hostId, 95);
        await report(hostId, 10);

        expect(notifyUser).not.toHaveBeenCalled();
    });
});

describe('maintenance on monitors and the public page', () => {
    async function setup() {
        const user = await createUser();
        const ids = [];

        for (const name of ['api', 'web']) {
            const created = await request(app)
                .post('/api/monitors')
                .set(authHeader(user.token))
                .send({ name, url: 'https://example.com' });

            expect(created.status).toBe(201);
            ids.push(created.body.id);
        }

        const page = await request(app)
            .put('/api/status-pages')
            .set(authHeader(user.token))
            .send({ title: 'Status', is_public: true, monitor_ids: ids });

        expect(page.status).toBe(200);
        return { user, ids, slug: page.body.page.slug };
    }

    const addResult = (monitorId, status, inMaintenance = false, minutesAgo = 0) =>
        pool.query(
            `INSERT INTO monitor_results
                (monitor_id, status, response_time_ms, in_maintenance, checked_at)
             VALUES ($1, $2, 100, $3, NOW() - ($4 * INTERVAL '1 minute'))`,
            [monitorId, status, inMaintenance, minutesAgo]
        );

    const publicPage = (slug) => request(app).get(`/api/public/status/${slug}`);

    test('shows Under maintenance and upcoming windows without reasons', async () => {
        const { user, ids, slug } = await setup();
        await addResult(ids[0], 'DOWN', true);
        await addResult(ids[1], 'UP');
        await addWindow(user.id, ids[0], -5, 30, 'secret internal note');
        await addWindow(user.id, null, 60, 120);

        const response = await publicPage(slug);

        expect(response.body.overall_status).toBe('MAINTENANCE');
        expect(response.body.monitors.map(m => m.status))
            .toEqual(['MAINTENANCE', 'UP']);
        expect(response.body.maintenance.active).toEqual([
            expect.objectContaining({ monitors: ['api'] })
        ]);
        expect(response.body.maintenance.upcoming).toEqual([
            expect.objectContaining({ monitors: ['api', 'web'] })
        ]);
        expect(JSON.stringify(response.body)).not.toContain('secret internal note');
    });

    test('a real outage still shows during maintenance', async () => {
        const { user, ids, slug } = await setup();
        await addResult(ids[0], 'DOWN', true);
        await addResult(ids[1], 'DOWN');
        await addWindow(user.id, ids[0], -5, 30);

        const response = await publicPage(slug);

        expect(response.body.overall_status).toBe('PARTIAL_OUTAGE');
    });

    test('flags monitors in an active window', async () => {
        const { user, ids } = await setup();
        await addWindow(user.id, ids[0], -5, 30);
        await addWindow(user.id, ids[1], 60, 90);

        const response = await request(app)
            .get('/api/monitors/status')
            .set(authHeader(user.token));

        expect(response.body.map(m => m.in_maintenance)).toEqual([true, false]);
        expect(response.body[0].maintenance_ends_at).toBeTruthy();
    });

    test('keeps maintenance visible in sampled history', async () => {
        const { user, ids } = await setup();
        // All three checks fall in one 30-day bucket (3.6 hours).
        await addResult(ids[0], 'UP', false, 3);
        await addResult(ids[0], 'DOWN', true, 2);
        await addResult(ids[0], 'UP', false, 1);

        const response = await request(app)
            .get(`/api/monitors/${ids[0]}/history?range=30d`)
            .set(authHeader(user.token));

        expect(response.body).toEqual([
            expect.objectContaining({
                status: 'UP',
                in_maintenance: false,
                had_maintenance: true
            })
        ]);
    });
});
