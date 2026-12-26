// An alert that starts during a maintenance window is announced after it ends,
// unless it was resolved or acknowledged in the meantime.
jest.mock('../src/services/notification.service', () => {
    const actual = jest.requireActual('../src/services/notification.service');

    return {
        ...actual,
        notifyUser: jest.fn().mockResolvedValue([])
    };
});

const {
    app,
    pool,
    request,
    resetDb,
    createUser,
    authHeader
} = require('./helpers');

const { evaluateAlerts } = require('../src/services/alert.service');
const { checkNoData } = require('../src/services/alertNoData.service');

beforeEach(async () => {
    await resetDb();
});

afterAll(async () => {
    await pool.end();
});

// A host with one CPU rule (reminders off) and a window that is open now.
async function setup(rule = {}) {
    const user = await createUser();
    const host = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name: 'patched-host' });
    const hostId = host.body.id;

    const created = await request(app)
        .post('/api/alert-rules')
        .set(authHeader(user.token))
        .send({
            metric_name: 'cpu_usage',
            operator: '>',
            threshold: 80,
            duration: 1,
            ...rule
        });
    expect(created.status).toBe(201);

    // New accounts get default rules; keep only the one under test.
    await pool.query('DELETE FROM alert_rules WHERE id <> $1', [created.body.id]);

    await pool.query(
        `INSERT INTO maintenance_windows (user_id, starts_at, ends_at)
         SELECT user_id, NOW() - INTERVAL '1 hour', NOW() + INTERVAL '1 hour'
         FROM hosts WHERE id = $1`,
        [hostId]
    );

    return { hostId };
}

const endWindow = () =>
    pool.query('UPDATE maintenance_windows SET ends_at = NOW()');

// Messages that were not suppressed, oldest first.
async function sentTypes() {
    const result = await pool.query(
        `SELECT event->>'type' AS type FROM alert_notification_outbox
         WHERE status <> 'suppressed' ORDER BY id`
    );
    return result.rows.map(row => row.type);
}

const acknowledge = 'UPDATE alerts SET acknowledged_at = NOW()';
const resolve = 'UPDATE alerts SET resolved_at = NOW()';

describe('threshold alerts', () => {
    const sample = (hostId, value = 95) =>
        evaluateAlerts({ host_id: hostId, cpu_usage: value });

    test('sends the first notice once after the window, then the recovery', async () => {
        const { hostId } = await setup();

        await sample(hostId);
        await sample(hostId);
        expect(await sentTypes()).toEqual([]);

        await endWindow();
        await sample(hostId);
        await sample(hostId);
        expect(await sentTypes()).toEqual(['HOST_METRIC_ALERT']);

        await sample(hostId, 10);
        expect(await sentTypes())
            .toEqual(['HOST_METRIC_ALERT', 'HOST_METRIC_RECOVERED']);
    });

    test('does not wait for the reminder interval', async () => {
        const { hostId } = await setup({ renotify_minutes: 60 });

        await sample(hostId);
        await endWindow();
        await sample(hostId);

        expect(await sentTypes()).toEqual(['HOST_METRIC_ALERT']);
    });

    test('sends nothing if the breach ended inside the window', async () => {
        const { hostId } = await setup();

        await sample(hostId);
        await sample(hostId, 10);
        await endWindow();
        await sample(hostId, 10);

        expect(await sentTypes()).toEqual([]);
    });

    test.each([
        ['acknowledged', acknowledge],
        ['resolved', resolve]
    ])('sends nothing if the alert was %s', async (_, sql) => {
        const { hostId } = await setup();

        await sample(hostId);
        await pool.query(sql);
        await endWindow();
        await sample(hostId);

        expect(await sentTypes()).toEqual([]);
    });
});

describe('no data alerts', () => {
    async function openDuringWindow() {
        const { hostId } = await setup({ threshold: 99, no_data_minutes: 10 });

        await pool.query(
            'UPDATE hosts SET last_seen_at = NOW() WHERE id = $1',
            [hostId]
        );
        await pool.query(
            `INSERT INTO metric_observations
                (host_id, sample_id, metric_name, value, tags, collected_at)
             VALUES ($1, gen_random_uuid(), 'cpu_usage', 10, '{}',
                     NOW() - INTERVAL '30 minutes')`,
            [hostId]
        );

        expect(await checkNoData()).toMatchObject({ opened: 1 });
        expect(await checkNoData()).toMatchObject({ announced: 0 });
    }

    test('sends the first notice once after the window', async () => {
        await openDuringWindow();
        expect(await sentTypes()).toEqual([]);

        await endWindow();

        expect(await checkNoData()).toMatchObject({ announced: 1 });
        expect(await checkNoData()).toMatchObject({ announced: 0 });
        expect(await sentTypes()).toEqual(['HOST_METRIC_NO_DATA']);
    });

    test.each([
        ['acknowledged', acknowledge],
        ['resolved', resolve]
    ])('sends nothing if the alert was %s', async (_, sql) => {
        await openDuringWindow();
        await pool.query(sql);
        await endWindow();

        expect(await checkNoData()).toMatchObject({ announced: 0 });
        expect(await sentTypes()).toEqual([]);
    });
});
