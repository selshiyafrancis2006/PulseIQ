jest.mock('../src/services/notification.service', () => ({
    ...jest.requireActual('../src/services/notification.service'),
    notifyUser: jest.fn()
}));

const { pool, resetDb, createUser } = require('./helpers');
const { notifyUser } = require('../src/services/notification.service');
const {
    processAlertNotificationOutbox
} = require('../src/services/alertNotificationOutbox.service');
const {
    inTransaction,
    queueMonitorNotification
} = require('../src/services/monitorNotification.service');

beforeAll(resetDb);
afterAll(() => pool.end());

test('a failed uptime message is retried on the failed channel only', async () => {
    await createUser();
    const userId = (await pool.query('SELECT MAX(id) AS id FROM users')).rows[0].id;

    await inTransaction((client) => queueMonitorNotification(
        client,
        { id: 1, user_id: userId },
        { type: 'DOWN' },
        { stream: 'status' }
    ));

    notifyUser.mockResolvedValueOnce([
        { channel_id: 1, ok: true },
        { channel_id: 2, ok: false, error: 'timeout' }
    ]);
    expect((await processAlertNotificationOutbox()).retry).toBe(1);

    await pool.query('UPDATE alert_notification_outbox SET next_attempt_at = NOW()');
    notifyUser.mockResolvedValueOnce([{ channel_id: 2, ok: true }]);
    expect((await processAlertNotificationOutbox()).sent).toBe(1);

    expect(notifyUser.mock.calls[1].slice(2, 4)).toEqual([[2], true]);
});
