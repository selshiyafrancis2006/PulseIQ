jest.mock('../src/config/db', () => ({
    query: jest.fn()
}));

jest.mock('../src/services/notification.service', () => ({
    notifyUser: jest.fn()
}));

jest.mock('../src/services/metricAlertNotification.service', () => ({
    isUserMuted: jest.fn()
}));

jest.mock('../src/services/anomalyEvents', () => ({
    buildAnomalyEvent: jest.fn()
}));

const db = require('../src/config/db');
const { notifyUser } = require('../src/services/notification.service');
const { isUserMuted } = require('../src/services/metricAlertNotification.service');
const { buildAnomalyEvent } = require('../src/services/anomalyEvents');

const {
    claimPendingAnomalies,
    dispatchAnomalyNotifications,
    minimumSeverity
} = require('../src/services/anomalyNotification.service');

function makeAnomaly(overrides = {}) {
    return {
        id: 101,
        host_id: 7,
        metric_name: 'cpu_usage',
        value: 95,
        baseline_mean: 40,
        baseline_stddev: 5,
        deviation_score: 11,
        severity: 'critical',
        status: 'open',
        bucket_start: new Date(Date.now() - 1000).toISOString(),
        timestamp: new Date(Date.now() - 1000).toISOString(),
        service_name: '',
        route: '',
        user_id: 12,
        host_name: 'web-1',
        ...overrides
    };
}

describe('anomaly notification lifecycle', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        db.query.mockReset();
        notifyUser.mockReset();
        isUserMuted.mockReset();
        buildAnomalyEvent.mockReset();

        process.env.ANOMALY_NOTIFY_MIN_SEVERITY = 'warning';
    });

    afterAll(() => {
        delete process.env.ANOMALY_NOTIFY_MIN_SEVERITY;
    });

    test('claims only open anomalies and excludes active series mutes', async () => {
        db.query.mockResolvedValue({ rows: [] });

        await claimPendingAnomalies(25);

        const [sql, params] = db.query.mock.calls[0];

        expect(sql).toContain("COALESCE(a.status, 'open') = 'open'");
        expect(sql).toContain('WITH suppressed AS');
        expect(sql).toContain('a.route IS NOT NULL AND a.ended_at IS NOT NULL');
        expect(sql).toContain('a.route IS NULL OR a.ended_at IS NULL');
        expect(sql).toContain('UPDATE anomalies a');
        expect(sql).toContain('NOT EXISTS');
        expect(sql).toContain('FROM anomaly_mutes m');
        expect(sql).toContain('m.muted_until > NOW()');
        expect(sql).toContain('FOR UPDATE OF a SKIP LOCKED');
        expect(params).toEqual([25, 5]);
    });

    test('marks an anomaly handled when a series is muted after the anomaly was claimed', async () => {
        const anomaly = makeAnomaly();

        db.query
            .mockResolvedValueOnce({ rows: [anomaly] })
            .mockResolvedValueOnce({
                rows: [{
                    host_id: anomaly.host_id,
                    metric_name: anomaly.metric_name,
                    service_name: anomaly.service_name,
                    route: anomaly.route
                }]
            })
            .mockResolvedValueOnce({ rows: [] });

        const summary = await dispatchAnomalyNotifications();

        expect(summary.claimed).toBe(1);
        expect(summary.skippedMuted).toBe(1);
        expect(summary.sent).toBe(0);

        const handledSql = db.query.mock.calls[2][0];

        expect(handledSql).toContain('SET notified_at = NOW()');
        expect(handledSql).toContain('notification_claimed_at = NULL');
        expect(notifyUser).not.toHaveBeenCalled();
        expect(isUserMuted).not.toHaveBeenCalled();
    });

    test('does not notify an anomaly whose status changed after claiming', async () => {
        const anomaly = makeAnomaly({ status: 'acknowledged' });

        db.query
            .mockResolvedValueOnce({ rows: [anomaly] })
            .mockResolvedValueOnce({ rows: [] })
            .mockResolvedValueOnce({ rows: [] });

        const summary = await dispatchAnomalyNotifications();

        expect(summary.claimed).toBe(1);
        expect(summary.sent).toBe(0);
        expect(notifyUser).not.toHaveBeenCalled();
        expect(isUserMuted).not.toHaveBeenCalled();

        expect(db.query.mock.calls[2][0]).toContain('SET notified_at = NOW()');
    });

    test('sends an eligible anomaly and marks it handled after delivery', async () => {
        const anomaly = makeAnomaly();
        const event = { type: 'ANOMALY', anomalyId: anomaly.id };

        db.query
            .mockResolvedValueOnce({ rows: [anomaly] })
            .mockResolvedValueOnce({ rows: [] })
            .mockResolvedValueOnce({ rows: [] });

        isUserMuted.mockResolvedValue(false);
        buildAnomalyEvent.mockReturnValue(event);
        notifyUser.mockResolvedValue([{ ok: true }]);

        const summary = await dispatchAnomalyNotifications();

        expect(summary.sent).toBe(1);
        expect(summary.failed).toBe(0);
        expect(isUserMuted).toHaveBeenCalledWith(
            anomaly.user_id, undefined, anomaly.host_id
        );
        expect(buildAnomalyEvent).toHaveBeenCalledWith(anomaly);
        expect(notifyUser).toHaveBeenCalledWith(anomaly.user_id, event);
        expect(db.query.mock.calls[2][0]).toContain('SET notified_at = NOW()');
    });

    test('releases the claim when notification delivery fails', async () => {
        const anomaly = makeAnomaly();

        db.query
            .mockResolvedValueOnce({ rows: [anomaly] })
            .mockResolvedValueOnce({ rows: [] })
            .mockResolvedValueOnce({ rows: [] });

        isUserMuted.mockResolvedValue(false);
        buildAnomalyEvent.mockReturnValue({ type: 'ANOMALY' });
        notifyUser.mockResolvedValue([]);

        const summary = await dispatchAnomalyNotifications();

        expect(summary.failed).toBe(1);
        expect(summary.sent).toBe(0);
        expect(db.query.mock.calls[2][0]).toContain(
            'SET notification_claimed_at = NULL'
        );
    });

    test('uses warning as the fallback for an invalid minimum severity', () => {
        expect(minimumSeverity({ ANOMALY_NOTIFY_MIN_SEVERITY: 'invalid' }))
            .toBe('warning');

        expect(minimumSeverity({ ANOMALY_NOTIFY_MIN_SEVERITY: 'critical' }))
            .toBe('critical');
    });
});
