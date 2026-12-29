jest.mock('../src/services/notification.service', () => {
    const actual = jest.requireActual('../src/services/notification.service');

    return {
        ...actual,
        notifyUser: jest.fn()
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

const { checkHostStatus } = require('../src/services/hostStatus.service');
const { notifyUser } = require('../src/services/notification.service');

let token;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function registerHost(name) {
    const response = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(token))
        .send({ name });

    expect(response.status).toBe(201);
    return response.body.id;
}

async function setLastSeen(hostId, sqlExpression) {
    // sqlExpression is a fixed string from this file, never user input
    await pool.query(
        `UPDATE hosts SET last_seen_at = ${sqlExpression} WHERE id = $1`,
        [hostId]
    );
}

async function lifecycleEvents(hostId) {
    const result = await pool.query(
        `SELECT metric_name
         FROM alerts
         WHERE host_id = $1
           AND metric_name IN ('host_offline', 'host_recovered')
         ORDER BY id ASC`,
        [hostId]
    );

    return result.rows.map((row) => row.metric_name);
}

beforeEach(() => {
    notifyUser.mockClear();
    notifyUser.mockResolvedValue([{ channel_id: 1, ok: true }]);
});

beforeAll(async () => {
    await resetDb();
    ({ token } = await createUser());
});

afterAll(async () => {
    await pool.end();
});

test('a host that has never reported produces no lifecycle events', async () => {
    const hostId = await registerHost('never-reported-host');

    await checkHostStatus();

    expect(await lifecycleEvents(hostId)).toEqual([]);
});

test('a recently seen host produces no lifecycle events', async () => {
    const hostId = await registerHost('fresh-host');
    await setLastSeen(hostId, 'NOW()');

    await checkHostStatus();

    expect(await lifecycleEvents(hostId)).toEqual([]);
});

test('offline and recovered events are created once per outage', async () => {
    const hostId = await registerHost('lifecycle-host');

    const ownerResult = await pool.query(
        'SELECT user_id FROM hosts WHERE id = $1',
        [hostId]
    );
    const ownerId = ownerResult.rows[0].user_id;

    // Outage 1: host goes stale -> exactly one offline event, even if the
    // job runs several times.
    await setLastSeen(hostId, "NOW() - INTERVAL '120 seconds'");
    await checkHostStatus();
    await checkHostStatus();
    expect(await lifecycleEvents(hostId)).toEqual(['host_offline']);
    expect(notifyUser).toHaveBeenCalledTimes(1);
    expect(notifyUser).toHaveBeenNthCalledWith(
        1,
        ownerId,
        expect.objectContaining({
            type: 'HOST_OFFLINE',
            host: { id: hostId, name: 'lifecycle-host' },
            message: 'Host lifecycle-host has stopped reporting.'
        }),
        null,
        false,
        { throwOnLookupError: true }
    );

    // Host reports again -> exactly one recovered event.
    await sleep(50);
    await setLastSeen(hostId, 'NOW()');
    await checkHostStatus();
    await checkHostStatus();
    expect(await lifecycleEvents(hostId)).toEqual([
        'host_offline',
        'host_recovered'
    ]);
    expect(notifyUser).toHaveBeenCalledTimes(2);
    expect(notifyUser).toHaveBeenNthCalledWith(
        2,
        ownerId,
        expect.objectContaining({
            type: 'HOST_RECOVERED',
            host: { id: hostId, name: 'lifecycle-host' },
            message: 'Host lifecycle-host is reporting again.'
        }),
        null,
        false,
        { throwOnLookupError: true }
    );

    // Outage 2 after recovery -> a new offline event.
    await sleep(50);
    await setLastSeen(hostId, "NOW() - INTERVAL '120 seconds'");
    await checkHostStatus();
    expect(await lifecycleEvents(hostId)).toEqual([
        'host_offline',
        'host_recovered',
        'host_offline'
    ]);
    expect(notifyUser).toHaveBeenCalledTimes(3);
});

test('a failed offline notification is retried', async () => {
    const hostId = await registerHost('retry-host');
    notifyUser.mockResolvedValue([{ channel_id: 1, ok: false, error: 'boom' }]);
    await setLastSeen(hostId, "NOW() - INTERVAL '120 seconds'");

    await checkHostStatus();

    const { rows } = await pool.query(
        `SELECT status, attempts, pending_channel_ids
         FROM alert_notification_outbox
         WHERE group_key = $1`,
        [`host-lifecycle:${hostId}`]
    );

    expect(rows).toEqual([
        { status: 'pending', attempts: 1, pending_channel_ids: [1] }
    ]);
});
