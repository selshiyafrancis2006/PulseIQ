const {
    buildSlackPayload,
    buildWebhookPayload,
    buildEmailMessage
} = require('../src/services/notification.service');

const alertEvent = {
    type: 'APM_ALERT',
    severity: 'Warning',
    message: 'p95 latency is 912ms on web-1',
    occurredAt: '2026-11-28T10:00:00.000Z',
    apm: {
        metric: 'apm_p95_latency',
        label: 'p95 latency',
        unit: 'ms',
        value: 912,
        threshold: 500,
        operator: '>',
        windowMinutes: 5,
        requests: 140,
        hostId: 4,
        hostName: 'web-1',
        service: 'checkout',
        route: '/api/orders'
    }
};

describe('APM notification formatting', () => {
    test('Slack message names the metric and is not a test notification', () => {
        const { text } = buildSlackPayload(alertEvent);

        expect(text).toContain('APM alert: p95 latency');
        expect(text).toContain('912ms');
        expect(text).not.toContain('test notification');
    });

    test('Slack message marks a recovery', () => {
        const { text } = buildSlackPayload({
            ...alertEvent,
            type: 'APM_RECOVERED'
        });

        expect(text).toContain('APM recovered');
    });

    test('webhook payload carries the APM details', () => {
        const payload = buildWebhookPayload(alertEvent);

        expect(payload.event).toBe('APM_ALERT');
        expect(payload.severity).toBe('Warning');
        expect(payload.apm).toMatchObject({
            metric: 'apm_p95_latency',
            value: 912,
            threshold: 500,
            host_name: 'web-1',
            service: 'checkout',
            route: '/api/orders'
        });
    });

    test('email has an APM subject and scope lines', () => {
        const { subject, text } = buildEmailMessage(alertEvent);

        expect(subject).toBe('[PulseIQ] APM alert: p95 latency on web-1');
        expect(text).toContain('Host: web-1');
        expect(text).toContain('Route: /api/orders');
        expect(text).toContain('Value: 912 ms');
        expect(text).not.toContain('Monitor:');
    });

    test('existing monitor events are unchanged', () => {
        const { subject } = buildEmailMessage({
            type: 'DOWN',
            monitor: { name: 'API', url: 'https://example.com' }
        });

        expect(subject).toBe('[PulseIQ] Monitor DOWN: API');
    });
});
