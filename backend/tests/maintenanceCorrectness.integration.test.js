// Regression tests: maintenance time must not count as downtime, alert
// hosts, or advance escalations, and old data must not look complete.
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

const { notifyUser } = require('../src/services/notification.service');
const { checkHostStatus } = require('../src/services/hostStatus.service');
const {
    processEscalation
} = require('../src/services/monitorEscalation.service');

beforeAll(async () => {
    await resetDb();
});

beforeEach(() => {
    notifyUser.mockClear();
});

afterAll(async () => {
    await pool.end();
});

async function createMonitor(token) {
    const response = await request(app)
        .post('/api/monitors')
        .set(authHeader(token))
        .send({
            name: 'maintenance-correctness',
            url: 'https://example.com',
            interval_seconds: 30
        });

    expect(response.status).toBe(201);
    return response.body;
}

// Times are minutes relative to now (negative = past).
async function addWindow(userId, monitorId, fromMinutes, toMinutes) {
    await pool.query(
        `INSERT INTO maintenance_windows
            (user_id, monitor_id, starts_at, ends_at)
         VALUES ($1, $2,
            NOW() + ($3 * INTERVAL '1 minute'),
            NOW() + ($4 * INTERVAL '1 minute'))`,
        [userId, monitorId, fromMinutes, toMinutes]
    );
}

async function userIdOf(monitorId) {
    const result = await pool.query(
        'SELECT user_id FROM monitors WHERE id = $1',
        [monitorId]
    );
    return result.rows[0].user_id;
}

// A check every 30 seconds from `fromMinutes` ago to `toMinutes` ago.
async function addChecks(monitorId, fromMinutes, toMinutes) {
    await pool.query(
        `INSERT INTO monitor_results (monitor_id, status, checked_at)
         SELECT $1, 'UP', t
         FROM generate_series(
            NOW() - ($2 * INTERVAL '1 minute'),
            NOW() - ($3 * INTERVAL '1 minute'),
            INTERVAL '30 seconds'
         ) AS t`,
        [monitorId, fromMinutes, toMinutes]
    );
}

function getUptime(token, monitorId) {
    return request(app)
        .get(`/api/monitors/${monitorId}/uptime?range=24h`)
        .set(authHeader(token));
}

async function ageMonitor(monitorId) {
    await pool.query(
        `UPDATE monitors SET created_at = NOW() - INTERVAL '8 hours'
         WHERE id = $1`,
        [monitorId]
    );
}

test('SLO does not count maintenance as downtime', async () => {
    const user = await createUser();
    const monitor = await createMonitor(user.token);
    const userId = await userIdOf(monitor.id);
    await ageMonitor(monitor.id);

    // Down 1 minute before a 6 hour window, recovered 1 minute after it.
    await addWindow(userId, monitor.id, -362, -2);
    await addChecks(monitor.id, 480, 362.5);
    await addChecks(monitor.id, 2, 0);
    await pool.query(
        `INSERT INTO monitor_events (monitor_id, type, created_at)
         VALUES ($1, 'UP', NOW() - INTERVAL '490 minutes'),
                ($1, 'DOWN', NOW() - INTERVAL '363 minutes'),
                ($1, 'UP', NOW() - INTERVAL '1 minute')`,
        [monitor.id]
    );

    const response = await getUptime(user.token, monitor.id);

    expect(response.status).toBe(200);
    expect(response.body.coverage).toBe('complete');
    expect(response.body.slo.observed_downtime_minutes).toBeCloseTo(2, 1);
    expect(response.body.slo.status).toBe('within_budget');
});

test('a monitor with no recent checks has incomplete coverage', async () => {
    const user = await createUser();
    const monitor = await createMonitor(user.token);
    await ageMonitor(monitor.id);
    await addChecks(monitor.id, 480, 360);

    const response = await getUptime(user.token, monitor.id);

    expect(response.body.coverage).toBe('insufficient_data');
});

test('host offline alerts wait for an account-wide window to end', async () => {
    const user = await createUser();
    const registered = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name: 'patched-host' });
    const hostId = registered.body.id;

    const { rows } = await pool.query(
        `UPDATE hosts SET last_seen_at = NOW() - INTERVAL '10 minutes'
         WHERE id = $1 RETURNING user_id`,
        [hostId]
    );
    await addWindow(rows[0].user_id, null, -30, 30);

    await checkHostStatus();
    expect(notifyUser).not.toHaveBeenCalled();

    await pool.query(
        'UPDATE maintenance_windows SET ends_at = NOW() WHERE user_id = $1',
        [rows[0].user_id]
    );
    await checkHostStatus();

    expect(notifyUser).toHaveBeenCalledTimes(1);
    expect(notifyUser.mock.calls[0][1].type).toBe('HOST_OFFLINE');
});

describe('escalation clock', () => {
    // Outage began `outageMinutes` ago; stages are due at 10 and 30 minutes.
    async function setUpOutage(outageMinutes, pausedMinutes = null) {
        const user = await createUser();
        const monitor = await createMonitor(user.token);
        const userId = await userIdOf(monitor.id);

        await pool.query(
            `INSERT INTO monitor_alert_state
                (monitor_id, outage_started_at, escalation_paused_at)
             VALUES ($1,
                NOW() - ($2 * INTERVAL '1 minute'),
                NOW() - ($3 * INTERVAL '1 minute'))`,
            [monitor.id, outageMinutes, pausedMinutes]
        );
        await pool.query(
            `INSERT INTO monitor_escalation_stages
                (monitor_id, stage_number, delay_minutes)
             VALUES ($1, 1, 10), ($1, 2, 30)`,
            [monitor.id]
        );

        return { userId, row: { ...monitor, user_id: userId } };
    }

    // Escalations are queued in the same transaction as the stage change.
    const sentStages = async (monitorId) => (await pool.query(
        `SELECT (event->>'escalationStage')::int AS stage
         FROM alert_notification_outbox
         WHERE group_key = $1 ORDER BY id`,
        [`monitor:${monitorId}:escalation`]
    )).rows.map(row => row.stage);

    test('excludes maintenance, counting overlapping windows once', async () => {
        const { userId, row } = await setUpOutage(75);
        await addWindow(userId, row.id, -63, -3);
        await addWindow(userId, null, -50, -3);

        // 75 minutes minus 60 of maintenance = 15 minutes down.
        await processEscalation(row, { status: 'DOWN' }, false);

        expect(await sentStages(row.id)).toEqual([1]);
    });

    test('does not subtract maintenance inside a flap pause twice', async () => {
        // Down 100 minutes, paused for the last 60, of which 40 were
        // maintenance: 40 minutes of real outage time.
        const { userId, row } = await setUpOutage(100, 60);
        await addWindow(userId, row.id, -50, -10);

        await processEscalation(row, { status: 'DOWN' }, false);

        expect(await sentStages(row.id)).toEqual([1, 2]);
    });
});
