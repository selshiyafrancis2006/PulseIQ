// Notifications are saved first and delivered afterwards, so a failed send or
// a restart does not lose them, and maintenance windows do not leave a
// "recovered" message without a start.
jest.mock('../src/services/notification.service', () => ({
    ...jest.requireActual('../src/services/notification.service'),
    notifyUser: jest.fn().mockResolvedValue([{ channel_id: 1, ok: true }])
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
const { evaluateAlerts } = require('../src/services/alert.service');
const {
    MAX_ATTEMPTS,
    retryDelaySeconds,
    processAlertNotificationOutbox
} = require('../src/services/alertNotificationOutbox.service');
const { evaluateApmRules, resetServiceColumnCache } =
    require('../src/services/apmAlerting.service');

async function createHostWithCpuRule() {
    const user = await createUser();

    const response = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name: `outbox-${Date.now()}-${Math.round(Math.random() * 1e6)}` });

    expect(response.status).toBe(201);

    const hostId = response.body.id;
    const owner = await pool.query('SELECT user_id FROM hosts WHERE id = $1', [hostId]);
    const userId = owner.rows[0].user_id;

    await pool.query('UPDATE alert_rules SET is_active = false WHERE user_id = $1', [userId]);

    const rule = await pool.query(
        `INSERT INTO alert_rules
            (metric_name, operator, threshold, duration, is_active, user_id)
         VALUES ('cpu_usage', '>', 80, 1, true, $1)
         RETURNING id`,
        [userId]
    );

    return { hostId, userId, ruleId: rule.rows[0].id };
}

const cpu = (hostId, value) => ({ host_id: hostId, cpu_usage: value });

const outbox = async () => (await pool.query(
    'SELECT * FROM alert_notification_outbox ORDER BY id'
)).rows;

const makeDue = () => pool.query(
    'UPDATE alert_notification_outbox SET next_attempt_at = NOW() WHERE status = \'pending\''
);

const addWindow = (userId, from, to) => pool.query(
    `INSERT INTO maintenance_windows (user_id, monitor_id, reason, starts_at, ends_at)
     VALUES ($1, NULL, 'test window', NOW() + $2::interval, NOW() + $3::interval)`,
    [userId, from, to]
);

const sentTypes = () => notifyUser.mock.calls.map(([, event]) => event.type);

beforeEach(async () => {
    await resetDb();
    notifyUser.mockReset();
    notifyUser.mockResolvedValue([{ channel_id: 1, ok: true }]);
});

afterAll(async () => {
    await pool.end();
});

describe('durable delivery', () => {
    test('zero eligible channels are not marked as sent', async () => {
        const { hostId } = await createHostWithCpuRule();

        notifyUser.mockResolvedValueOnce([]);

        await evaluateAlerts(cpu(hostId, 95));

        const [row] = await outbox();

        expect(row.status).toBe('pending');
        expect(row.attempts).toBe(1);
        expect(row.last_error).toBe(
            'No eligible notification channels are configured.'
        );
        expect(row.finished_at).toBeNull();
    });

    test('a message is saved as sent after a normal delivery', async () => {
        const { hostId } = await createHostWithCpuRule();

        await evaluateAlerts(cpu(hostId, 95));

        const rows = await outbox();

        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ status: 'sent', attempts: 1 });
        expect(rows[0].event.type).toBe('HOST_METRIC_ALERT');
        expect(rows[0].finished_at).not.toBeNull();
    });

    test('a failed send stays pending and is retried', async () => {
        const { hostId } = await createHostWithCpuRule();

        notifyUser.mockResolvedValueOnce([
            { channel_id: 7, ok: false, error: 'HTTP 500' }
        ]);

        await evaluateAlerts(cpu(hostId, 95));

        let [row] = await outbox();

        expect(row.status).toBe('pending');
        expect(row.attempts).toBe(1);
        expect(row.last_error).toBe('HTTP 500');
        expect(row.pending_channel_ids).toEqual([7]);
        expect(new Date(row.next_attempt_at).getTime()).toBeGreaterThan(Date.now());

        // Not due yet: nothing is sent.
        await processAlertNotificationOutbox();
        expect(notifyUser).toHaveBeenCalledTimes(1);

        await makeDue();
        const summary = await processAlertNotificationOutbox();

        expect(summary.sent).toBe(1);

        // The retry goes only to the channel that failed.
        expect(notifyUser).toHaveBeenLastCalledWith(
            expect.any(Number),
            expect.objectContaining({ type: 'HOST_METRIC_ALERT' }),
            [7],
            true,
            { throwOnLookupError: true }
        );

        [row] = await outbox();
        expect(row.status).toBe('sent');
        expect(row.attempts).toBe(2);
        expect(row.last_error).toBeNull();
    });

    test('a send that throws is retried too', async () => {
        const { hostId } = await createHostWithCpuRule();

        notifyUser.mockRejectedValueOnce(new Error('smtp down'));
        await evaluateAlerts(cpu(hostId, 95));

        let [row] = await outbox();
        expect(row).toMatchObject({ status: 'pending', last_error: 'smtp down' });

        await makeDue();
        await processAlertNotificationOutbox();

        [row] = await outbox();
        expect(row.status).toBe('sent');
    });

    test('a channel lookup failure is retried instead of marked sent', async () => {
        const { hostId } = await createHostWithCpuRule();

        notifyUser.mockRejectedValueOnce(new Error('Database unavailable'));

        await evaluateAlerts(cpu(hostId, 95));

        let [row] = await outbox();

        expect(row.status).toBe('pending');
        expect(row.last_error).toBe('Database unavailable');
        expect(notifyUser).toHaveBeenCalledWith(
            expect.any(Number),
            expect.objectContaining({ type: 'HOST_METRIC_ALERT' }),
            null,
            false,
            { throwOnLookupError: true }
        );

        await makeDue();
        notifyUser.mockResolvedValueOnce([{ channel_id: 1, ok: true }]);

        const summary = await processAlertNotificationOutbox();

        expect(summary.sent).toBe(1);
        [row] = await outbox();
        expect(row.status).toBe('sent');
        expect(row.attempts).toBe(2);
    });

    test('it gives up after the maximum number of attempts', async () => {
        const { hostId } = await createHostWithCpuRule();

        notifyUser.mockResolvedValue([{ channel_id: 1, ok: false, error: 'nope' }]);

        await evaluateAlerts(cpu(hostId, 95));

        for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt += 1) {
            await makeDue();
            await processAlertNotificationOutbox();
        }

        const [row] = await outbox();

        expect(row.status).toBe('failed');
        expect(row.attempts).toBe(MAX_ATTEMPTS);
        expect(row.finished_at).not.toBeNull();
        expect(notifyUser).toHaveBeenCalledTimes(MAX_ATTEMPTS);

        // A failed message is not picked up again.
        await makeDue();
        await processAlertNotificationOutbox();
        expect(notifyUser).toHaveBeenCalledTimes(MAX_ATTEMPTS);
    });

    test('a message saved before a restart is delivered afterwards', async () => {
        const { hostId } = await createHostWithCpuRule();

        notifyUser.mockResolvedValueOnce([{ channel_id: 3, ok: false, error: 'down' }]);
        await evaluateAlerts(cpu(hostId, 95));

        // Only the database remembers it: nothing in memory is used.
        await makeDue();
        notifyUser.mockClear();
        await processAlertNotificationOutbox();

        expect(notifyUser).toHaveBeenCalledTimes(1);
    });

    test('a message claimed by a process that died is delivered after its lease', async () => {
        const { hostId } = await createHostWithCpuRule();

        notifyUser.mockImplementationOnce(() => new Promise(() => {}));

        // The first process claims the message and never reports back.
        void evaluateAlerts(cpu(hostId, 95));
        await new Promise((resolve) => setTimeout(resolve, 400));

        const [claimed] = await outbox();
        expect(claimed.status).toBe('pending');
        expect(claimed.attempts).toBe(1);

        // Another worker leaves it alone while the lease is valid...
        notifyUser.mockClear();
        await processAlertNotificationOutbox();
        expect(notifyUser).not.toHaveBeenCalled();

        // ...and takes it over when the lease has expired.
        await makeDue();
        await processAlertNotificationOutbox();
        expect(notifyUser).toHaveBeenCalledTimes(1);
        expect((await outbox())[0].status).toBe('sent');
    });

    test('a recovery never overtakes the alert it follows', async () => {
        const { hostId } = await createHostWithCpuRule();

        notifyUser.mockResolvedValueOnce([{ channel_id: 1, ok: false, error: 'down' }]);

        await evaluateAlerts(cpu(hostId, 95));
        await evaluateAlerts(cpu(hostId, 30));

        expect(sentTypes()).toEqual(['HOST_METRIC_ALERT']);

        await makeDue();
        await processAlertNotificationOutbox();

        expect(sentTypes()).toEqual([
            'HOST_METRIC_ALERT',
            'HOST_METRIC_ALERT',
            'HOST_METRIC_RECOVERED'
        ]);
    });

    test('the wait between attempts doubles and is capped', () => {
        const delays = [1, 2, 3, 4].map(retryDelaySeconds);

        expect(delays[1]).toBe(delays[0] * 2);
        expect(delays[2]).toBe(delays[0] * 4);
        expect(retryDelaySeconds(40)).toBe(15 * 60);
    });

    test('APM notifications are durable as well', async () => {
        resetServiceColumnCache();

        const user = await createUser();
        const hostResponse = await request(app)
            .post('/api/hosts/register')
            .set(authHeader(user.token))
            .send({ name: `apm-outbox-${Date.now()}` });
        const hostId = hostResponse.body.id;
        const owner = await pool.query('SELECT user_id FROM hosts WHERE id = $1', [hostId]);
        const userId = owner.rows[0].user_id;

        await pool.query(
            `DELETE FROM alert_rules
             WHERE user_id = $1 AND metric_name LIKE 'apm\\_%'`,
            [userId]
        );

        const rule = await request(app)
            .post('/api/alert-rules')
            .set(authHeader(user.token))
            .send({
                metric_name: 'apm_p95_ms',
                operator: '>',
                threshold: 500,
                duration: 1,
                window_minutes: 5,
                min_requests: 20,
                host_id: hostId
            });

        expect(rule.status).toBe(201);

        await pool.query(
            `INSERT INTO traces (host_id, method, route, status_code, duration_ms, timestamp)
             SELECT $1, 'GET', '/slow', 200, 900, NOW() - INTERVAL '1 minute'
                    + (g * INTERVAL '1 second') * 0.5 - INTERVAL '30 seconds'
             FROM generate_series(1, 30) g`,
            [hostId]
        );

        notifyUser.mockResolvedValueOnce([{ channel_id: 1, ok: false, error: 'down' }]);

        await evaluateApmRules(new Date());

        let [row] = await outbox();

        expect(row.event.type).toBe('APM_ALERT');
        expect(row.status).toBe('pending');

        await makeDue();
        await processAlertNotificationOutbox();

        [row] = await outbox();
        expect(row.status).toBe('sent');
        expect(notifyUser).toHaveBeenCalledTimes(2);
    });
});

describe('maintenance windows and recovery messages', () => {
    test('an alert muted during a window does not send a recovery later', async () => {
        const { hostId, userId } = await createHostWithCpuRule();

        await addWindow(userId, '-1 hour', '1 hour');
        await evaluateAlerts(cpu(hostId, 95));

        // The window ends while the alert is still open.
        await pool.query('UPDATE maintenance_windows SET ends_at = NOW() - INTERVAL \'1 second\'');
        await evaluateAlerts(cpu(hostId, 30));

        expect(notifyUser).not.toHaveBeenCalled();

        const rows = await outbox();

        expect(rows.map((row) => row.status)).toEqual(['suppressed', 'suppressed']);
        expect(rows[0].last_error).toMatch(/maintenance/);
        expect(rows[1].last_error).toMatch(/muted/);
    });

    test('the next alert after the window is announced and recovered normally', async () => {
        const { hostId, userId } = await createHostWithCpuRule();

        await addWindow(userId, '-1 hour', '1 hour');
        await evaluateAlerts(cpu(hostId, 95));
        await pool.query('UPDATE maintenance_windows SET ends_at = NOW() - INTERVAL \'1 second\'');
        await evaluateAlerts(cpu(hostId, 30));

        await evaluateAlerts(cpu(hostId, 96));
        await evaluateAlerts(cpu(hostId, 20));

        expect(sentTypes()).toEqual(['HOST_METRIC_ALERT', 'HOST_METRIC_RECOVERED']);

        const state = await pool.query('SELECT trigger_notified FROM alert_rule_states');
        expect(state.rows[0].trigger_notified).toBe(true);
    });

    test('an alert announced before the window keeps its recovery muted inside it', async () => {
        const { hostId, userId } = await createHostWithCpuRule();

        await evaluateAlerts(cpu(hostId, 95));
        await addWindow(userId, '-1 hour', '1 hour');
        await evaluateAlerts(cpu(hostId, 30));

        expect(sentTypes()).toEqual(['HOST_METRIC_ALERT']);
    });

    test('the alert is still saved in the history while muted', async () => {
        const { hostId, userId } = await createHostWithCpuRule();

        await addWindow(userId, '-1 hour', '1 hour');
        await evaluateAlerts(cpu(hostId, 95));

        const alerts = await pool.query('SELECT COUNT(*)::int AS n FROM alerts WHERE host_id = $1', [hostId]);
        expect(alerts.rows[0].n).toBe(1);
    });
});
