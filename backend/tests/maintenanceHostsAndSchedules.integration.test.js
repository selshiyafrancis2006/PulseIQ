// Maintenance tier 3: host windows and weekly recurring windows.
jest.mock('../src/services/notification.service', () => ({
    ...jest.requireActual('../src/services/notification.service'),
    notifyUser: jest.fn().mockResolvedValue([])
}));

const {
    app, pool, request, resetDb, createUser, authHeader
} = require('./helpers');
const { notifyUser } = require('../src/services/notification.service');
const { isUserMuted } = require('../src/services/metricAlertNotification.service');
const { checkHostStatus } = require('../src/services/hostStatus.service');
const {
    materializeSchedules
} = require('../src/services/maintenanceSchedule.service');

beforeEach(async () => {
    await resetDb();
    notifyUser.mockClear();
});

afterAll(async () => {
    await pool.end();
});

const post = (user, path, body) =>
    request(app).post(path).set(authHeader(user.token)).send(body);
const get = (user, path) => request(app).get(path).set(authHeader(user.token));
const del = (user, path) => request(app).delete(path).set(authHeader(user.token));

async function registerHost(user, name) {
    const response = await post(user, '/api/hosts/register', { name });
    expect(response.status).toBe(201);
    return response.body.id;
}

async function createMonitor(user) {
    const response = await post(user, '/api/monitors', {
        name: 'api', url: 'https://example.com'
    });
    expect(response.status).toBe(201);
    return response.body.id;
}

const windowsUrl = '/api/maintenance-windows';
const schedulesUrl = `${windowsUrl}/schedules`;

describe('host windows', () => {
    async function setup() {
        const user = await createUser();
        const patched = await registerHost(user, 'db-01');
        const other = await registerHost(user, 'web-01');
        const monitorId = await createMonitor(user);
        const created = await post(user, windowsUrl, {
            host_id: patched, duration_minutes: 60
        });

        expect(created.status).toBe(201);
        expect(created.body).toMatchObject({
            host_id: patched, host_name: 'db-01', monitor_id: null
        });
        return { user, patched, other, monitorId };
    }

    test('mutes only that host, not the account or its monitors', async () => {
        const { user, patched, other, monitorId } = await setup();

        expect(await isUserMuted(user.id, pool, patched)).toBe(true);
        expect(await isUserMuted(user.id, pool, other)).toBe(false);
        // API tests and other account-level alerts pass no host.
        expect(await isUserMuted(user.id)).toBe(false);

        const status = await get(user, '/api/monitors/status');
        expect(status.body.find((m) => m.id === monitorId).in_maintenance)
            .toBe(false);
    });

    test('suppresses offline alerts for that host only', async () => {
        const { patched, other } = await setup();
        await pool.query(
            `UPDATE hosts SET last_seen_at = NOW() - INTERVAL '1 hour'`
        );

        await checkHostStatus();

        const alerts = await pool.query(
            `SELECT host_id FROM alerts WHERE metric_name = 'host_offline'`
        );
        expect(alerts.rows.map((row) => row.host_id)).toEqual([other]);
        expect(alerts.rows.map((row) => row.host_id)).not.toContain(patched);
    });

    test('rejects another user\'s host and a double target', async () => {
        const { user, patched, monitorId } = await setup();
        const stranger = await createUser();

        const foreign = await post(stranger, windowsUrl, {
            host_id: patched, duration_minutes: 5
        });
        const both = await post(user, windowsUrl, {
            host_id: patched, monitor_id: monitorId, duration_minutes: 5
        });

        expect(foreign.status).toBe(404);
        expect(both.status).toBe(400);
    });

    test('an edit can move an upcoming window to everything', async () => {
        const user = await createUser();
        const hostId = await registerHost(user, 'db-01');
        const created = await post(user, windowsUrl, {
            host_id: hostId,
            starts_at: new Date(Date.now() + 3600000).toISOString(),
            duration_minutes: 60
        });

        const updated = await request(app)
            .patch(`${windowsUrl}/${created.body.id}`)
            .set(authHeader(user.token))
            .send({ monitor_id: null, host_id: null });

        expect(updated.status).toBe(200);
        expect(updated.body.host_id).toBeNull();
        expect(updated.body.monitor_id).toBeNull();
    });
});

describe('recurring windows', () => {
    const everyDay = [0, 1, 2, 3, 4, 5, 6];
    const weekly = (extra = {}) => ({
        weekdays: [0],
        start_time: '02:00',
        duration_minutes: 60,
        timezone: 'Asia/Kolkata',
        ...extra
    });

    const occurrences = (scheduleId) => pool.query(
        `SELECT id, starts_at, ends_at,
                to_char(starts_at AT TIME ZONE s_zone, 'Dy HH24:MI') AS local
         FROM maintenance_windows w
         CROSS JOIN LATERAL (
            SELECT timezone AS s_zone FROM maintenance_schedules
            WHERE id = w.schedule_id
         ) z
         WHERE schedule_id = $1
         ORDER BY starts_at`,
        [scheduleId]
    ).then((result) => result.rows);

    test('creates Sunday 2 AM occurrences in the chosen zone', async () => {
        const user = await createUser();

        const created = await post(user, schedulesUrl, weekly());

        expect(created.status).toBe(201);
        expect(created.body.next_starts_at).toBeTruthy();

        const rows = await occurrences(created.body.id);
        expect(rows.length).toBeGreaterThanOrEqual(2);
        expect(rows.every((row) => row.local === 'Sun 02:00')).toBe(true);
        expect(rows.every((row) => row.ends_at - row.starts_at === 3600000))
            .toBe(true);
    });

    test('accepts the old zone name browsers report', async () => {
        const user = await createUser();

        const created = await post(
            user, schedulesUrl, weekly({ timezone: 'Asia/Calcutta' })
        );

        expect(created.status).toBe(201);
        expect(['Asia/Kolkata', 'Asia/Calcutta']).toContain(created.body.timezone);
    });

    test('keeps the local time across daylight saving', async () => {
        const user = await createUser();
        const created = await post(user, schedulesUrl, weekly({
            weekdays: everyDay, start_time: '09:00', timezone: 'Europe/London'
        }));

        const rows = await occurrences(created.body.id);
        expect(rows.every((row) => row.local.endsWith('09:00'))).toBe(true);
    });

    test('does not duplicate, and a skipped occurrence stays skipped', async () => {
        const user = await createUser();
        const created = await post(
            user, schedulesUrl, weekly({ weekdays: everyDay })
        );
        const before = await occurrences(created.body.id);

        await materializeSchedules();
        expect(await occurrences(created.body.id)).toHaveLength(before.length);

        const skipped = await del(user, `${windowsUrl}/${before[3].id}`);
        expect(skipped.status).toBe(200);
        await materializeSchedules();
        expect(await occurrences(created.body.id))
            .toHaveLength(before.length - 1);
    });

    test('stopping removes future occurrences and keeps history', async () => {
        const user = await createUser();
        const created = await post(
            user, schedulesUrl, weekly({ weekdays: everyDay })
        );
        const [first] = await occurrences(created.body.id);
        await pool.query(
            `UPDATE maintenance_windows
             SET starts_at = NOW() - INTERVAL '2 hours',
                 ends_at = NOW() - INTERVAL '1 hour'
             WHERE id = $1`,
            [first.id]
        );

        const stopped = await del(user, `${schedulesUrl}/${created.body.id}`);

        expect(stopped.status).toBe(200);
        expect((await get(user, schedulesUrl)).body).toEqual([]);
        expect((await occurrences(created.body.id)).map((row) => row.id))
            .toEqual([first.id]);
    });

    test('validates input and ownership', async () => {
        const user = await createUser();
        const stranger = await createUser();

        for (const bad of [
            { weekdays: [] },
            { weekdays: [7] },
            { start_time: '25:00' },
            { duration_minutes: 1441 },
            { timezone: 'Mars/Olympus' }
        ]) {
            const response = await post(user, schedulesUrl, weekly(bad));
            expect(response.status).toBe(400);
        }

        const created = await post(user, schedulesUrl, weekly());
        const foreign = await del(stranger, `${schedulesUrl}/${created.body.id}`);
        expect(foreign.status).toBe(404);
        const overflow = await del(user, `${schedulesUrl}/2147483648`);
        expect(overflow.status).toBe(400);
    });
});
