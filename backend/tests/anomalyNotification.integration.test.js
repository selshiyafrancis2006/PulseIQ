// Runs the real claim query against Postgres. The unit tests mock the
// database, so they cannot tell which rows the query actually picks up.
jest.mock('../src/services/notification.service', () => ({
    ...jest.requireActual('../src/services/notification.service'),
    notifyUser: jest.fn()
}));

const {
    pool,
    resetDb,
    createUser,
    request,
    app,
    authHeader
} = require('./helpers');
const { notifyUser } = require('../src/services/notification.service');
const {
    dispatchAnomalyNotifications
} = require('../src/services/anomalyNotification.service');

async function createHost() {
    const user = await createUser();
    const response = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name: `anomaly-notify-${Date.now()}-${Math.random()}` });

    expect(response.status).toBe(201);

    return { userId: user.id, hostId: response.body.id };
}

// A host metric incident, shaped as baseline.service writes it: ended_at set.
async function insertHostAnomaly(hostId, hoursAgo = 1) {
    const result = await pool.query(
        `INSERT INTO anomalies
            (host_id, metric_name, value, baseline_mean, baseline_stddev,
             deviation_score, severity, bucket_start, ended_at)
         VALUES ($1, 'cpu_usage', 95, 30, 3, 21, 'critical',
                 NOW() - ($2 * INTERVAL '1 hour'),
                 NOW() - ($2 * INTERVAL '1 hour') + INTERVAL '5 minutes')
         RETURNING id`,
        [hostId, hoursAgo]
    );

    return result.rows[0].id;
}

// An APM route incident: ended_at stays NULL until the route recovers.
async function insertApmAnomaly(hostId, ended) {
    const result = await pool.query(
        `INSERT INTO anomalies
            (host_id, metric_name, value, baseline_mean, baseline_stddev,
             deviation_score, severity, route, ended_at)
         VALUES ($1, 'apm_p95_ms', 900, 100, 20, 40, 'critical', $2,
                 CASE WHEN $3 THEN NOW() END)
         RETURNING id`,
        [hostId, ended ? '/recovered' : '/open', ended]
    );

    return result.rows[0].id;
}

async function isHandled(id) {
    const result = await pool.query(
        'SELECT notified_at FROM anomalies WHERE id = $1',
        [id]
    );

    return result.rows[0].notified_at !== null;
}

afterAll(async () => {
    await pool.end();
});

beforeEach(async () => {
    await resetDb();
    notifyUser.mockReset();
    notifyUser.mockResolvedValue([{ ok: true }]);
});

describe('anomaly notifications against the database', () => {
    test('notifies a host anomaly once even though it has ended_at', async () => {
        const { userId, hostId } = await createHost();
        const id = await insertHostAnomaly(hostId);

        const first = await dispatchAnomalyNotifications();
        const second = await dispatchAnomalyNotifications();

        expect(first).toMatchObject({ claimed: 1, sent: 1, failed: 0 });
        expect(second.claimed).toBe(0);
        expect(notifyUser).toHaveBeenCalledTimes(1);
        expect(notifyUser).toHaveBeenCalledWith(
            userId,
            expect.objectContaining({ anomalyId: id, severity: 'Critical' })
        );
        expect(await isHandled(id)).toBe(true);
    });

    test('notifies an open APM incident but not a recovered one', async () => {
        const { hostId } = await createHost();
        const open = await insertApmAnomaly(hostId, false);
        const recovered = await insertApmAnomaly(hostId, true);

        const summary = await dispatchAnomalyNotifications();

        expect(summary).toMatchObject({ claimed: 1, sent: 1 });
        expect(notifyUser.mock.calls[0][1].anomalyId).toBe(open);
        expect(await isHandled(recovered)).toBe(true);
    });

    test('does not send a host anomaly older than 24 hours', async () => {
        const { hostId } = await createHost();
        const id = await insertHostAnomaly(hostId, 30);

        const summary = await dispatchAnomalyNotifications();

        expect(summary).toMatchObject({ claimed: 1, sent: 0, skippedStale: 1 });
        expect(notifyUser).not.toHaveBeenCalled();
        expect(await isHandled(id)).toBe(true);
    });

    test('drops a host anomaly whose series is muted', async () => {
        const { userId, hostId } = await createHost();
        const id = await insertHostAnomaly(hostId);

        await pool.query(
            `INSERT INTO anomaly_mutes (user_id, host_id, metric_name, muted_until)
             VALUES ($1, $2, 'cpu_usage', NOW() + INTERVAL '1 hour')`,
            [userId, hostId]
        );

        const summary = await dispatchAnomalyNotifications();

        expect(summary.claimed).toBe(0);
        expect(notifyUser).not.toHaveBeenCalled();
        expect(await isHandled(id)).toBe(true);
    });
});
