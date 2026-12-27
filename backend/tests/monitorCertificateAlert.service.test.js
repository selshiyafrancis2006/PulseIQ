jest.mock('../src/config/db', () => ({
    query: jest.fn(),
    connect: jest.fn()
}));

jest.mock('../src/services/alertNotificationOutbox.service', () => ({
    enqueueAlertNotification: jest.fn(),
    processAlertNotificationOutbox: jest.fn()
}));

const db = require('../src/config/db');
const {
    enqueueAlertNotification: enqueue
} = require('../src/services/alertNotificationOutbox.service');

const client = { query: jest.fn(), release: jest.fn() };

const queued = (event) => [
    client,
    expect.objectContaining({ userId: 2, event: expect.objectContaining(event) })
];

const {
    getCertificateAlertLevel,
    getCertificateAlertEvent,
    processCertificateAlert
} = require('../src/services/monitorCertificateAlert.service');

describe('monitorCertificateAlert.service', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        db.connect.mockResolvedValue(client);
    });

    test.each([
        [30, 0],
        [15, 0],
        [14, 1],
        [8, 1],
        [7, 2],
        [2, 2],
        [1, 3],
        [0, 3],
        [-1, 4],
        [null, 0],
        [undefined, 0]
    ])('days remaining %s gives alert level %s', (days, expected) => {
        expect(getCertificateAlertLevel(days)).toBe(expected);
    });

    test('uses certificate-specific event types and messages', () => {
        expect(getCertificateAlertEvent(1).type).toBe('CERTIFICATE_EXPIRING');
        expect(getCertificateAlertEvent(4).type).toBe('CERTIFICATE_EXPIRED');
        expect(getCertificateAlertEvent(0)).toBeNull();
    });

    test('does nothing when certificate expiry data is missing', async () => {
        await processCertificateAlert(
            { id: 1, user_id: 2 },
            { certificateExpiresAt: null, certificateDaysRemaining: 5 }
        );

        expect(db.query).not.toHaveBeenCalled();
        expect(enqueue).not.toHaveBeenCalled();
    });

    test('records certificate expiry outside the warning window without notifying', async () => {
        db.query.mockResolvedValueOnce({ rows: [{ last_alert_level: 0 }] });

        await processCertificateAlert(
            { id: 1, user_id: 2 },
            {
                certificateExpiresAt: '2027-01-15T12:00:00.000Z',
                certificateDaysRemaining: 30
            }
        );

        expect(db.query).toHaveBeenCalledTimes(1);
        expect(db.query.mock.calls[0][0]).toContain(
            'monitor_certificate_alert_state'
        );
        expect(enqueue).not.toHaveBeenCalled();
    });

    test('sends an alert when a threshold is reached and a channel succeeds', async () => {
        db.query
            .mockResolvedValueOnce({ rows: [{ last_alert_level: 0 }] });
        await processCertificateAlert(
            { id: 1, user_id: 2, name: 'Example', url: 'https://example.com' },
            {
                certificateExpiresAt: '2027-01-15T12:00:00.000Z',
                certificateDaysRemaining: 7
            }
        );

        expect(enqueue).toHaveBeenCalledWith(...queued({
            type: 'CERTIFICATE_EXPIRING',
            message: 'SSL certificate expires within 7 days',
            certificateDaysRemaining: 7
        }));

        expect(client.query).toHaveBeenCalledWith(
            expect.stringContaining('SET last_alert_level = $2'),
            [1, 2]
        );
    });

    test('saves the threshold in the same transaction as its message', async () => {
        db.query
            .mockResolvedValueOnce({ rows: [{ last_alert_level: 0 }] });
        await processCertificateAlert(
            { id: 1, user_id: 2, name: 'Example', url: 'https://example.com' },
            {
                certificateExpiresAt: '2027-01-15T12:00:00.000Z',
                certificateDaysRemaining: 14
            }
        );

        expect(client.query.mock.calls.map(([sql]) => sql.trim().split(/\s+/)[0]))
            .toEqual(['BEGIN', 'UPDATE', 'COMMIT']);
        expect(client.query.mock.calls[1][1]).toEqual([1, 1]);
        expect(enqueue).toHaveBeenCalledTimes(1);
    });

    test('does not retry a failed notification at an already attempted threshold', async () => {
        db.query.mockResolvedValueOnce({ rows: [{ last_alert_level: 1 }] });

        await processCertificateAlert(
            { id: 1, user_id: 2, name: 'Example', url: 'https://example.com' },
            {
                certificateExpiresAt: '2027-01-15T12:00:00.000Z',
                certificateDaysRemaining: 14
            }
        );

        expect(db.query).toHaveBeenCalledTimes(1);
        expect(enqueue).not.toHaveBeenCalled();
    });

    test('does not repeat an alert level already recorded for the same expiry', async () => {
        db.query.mockResolvedValueOnce({ rows: [{ last_alert_level: 2 }] });

        await processCertificateAlert(
            { id: 1, user_id: 2, name: 'Example', url: 'https://example.com' },
            {
                certificateExpiresAt: '2027-01-15T12:00:00.000Z',
                certificateDaysRemaining: 7
            }
        );

        expect(enqueue).not.toHaveBeenCalled();
        expect(db.query).toHaveBeenCalledTimes(1);
    });
});

    test('resets the alert level when the certificate expiry date changes', async () => {
        db.query
            .mockResolvedValueOnce({ rows: [{ last_alert_level: 0 }] });
        await processCertificateAlert(
            { id: 1, user_id: 2, name: 'Renewed site', url: 'https://example.com' },
            {
                certificateExpiresAt: '2027-02-15T12:00:00.000Z',
                certificateDaysRemaining: 7
            }
        );

        expect(db.query.mock.calls[0][0]).toContain(
            'IS DISTINCT FROM EXCLUDED.certificate_expires_at'
        );
        expect(enqueue).toHaveBeenCalledWith(...queued({
            certificateExpiresAt: '2027-02-15T12:00:00.000Z',
            message: 'SSL certificate expires within 7 days'
        }));
    });
