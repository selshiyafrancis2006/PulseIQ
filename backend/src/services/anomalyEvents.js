// Notification events for anomalies (host metrics and APM route latency).
//
// notification.service.js hands any event whose type starts with ANOMALY_ to
// the builders in this file, so the existing Slack, webhook and email
// channels carry anomalies without a separate delivery path.

const { describeAnomalyMetric, directionFromValues } =
    require('../config/anomalyMetrics');

const ANOMALY_DETECTED = 'ANOMALY_DETECTED';

function isAnomalyEvent(event) {
    return Boolean(
        event &&
        typeof event.type === 'string' &&
        event.type.startsWith('ANOMALY_')
    );
}

const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);

function formatValue(value, unit) {
    const number = Number(value);

    if (!Number.isFinite(number)) return 'n/a';

    const rounded = Math.round(number * 100) / 100;

    if (!unit) return String(rounded);

    return unit === '%' ? `${rounded}%` : `${rounded} ${unit}`;
}

// row: an anomalies row joined with hosts (host_name) and user_id.
function buildAnomalyEvent(row) {
    const { label, unit } = describeAnomalyMetric(row.metric_name);
    const severity = row.severity === 'critical' ? 'critical' : 'warning';
    const direction = directionFromValues(row.value, row.baseline_mean);

    const scope = [
        row.host_name || `Host ${row.host_id}`,
        row.service_name ? `service ${row.service_name}` : null,
        row.route ? `route ${row.route}` : null
    ].filter(Boolean).join(' / ');

    const valueText = formatValue(row.value, unit);
    const baselineText = formatValue(row.baseline_mean, unit);
    const score = Math.round(Math.abs(Number(row.deviation_score)) * 10) / 10;

    return {
        type: ANOMALY_DETECTED,
        host: { id: row.host_id, name: row.host_name || `Host ${row.host_id}` },
        anomalyId: row.id,
        metricName: row.metric_name,
        metricLabel: label,
        unit,
        value: Number(row.value),
        baselineMean: Number(row.baseline_mean),
        baselineStddev: Number(row.baseline_stddev),
        deviationScore: Number(row.deviation_score),
        valueText,
        baselineText,
        severity: capitalize(severity),
        direction,
        service: row.service_name || null,
        route: row.route || null,
        message:
            `${label} ${direction === 'spike' ? 'spiked to' : 'dropped to'} ${valueText} ` +
            `(baseline ${baselineText}, ${score} sigma) on ${scope}`,
        occurredAt: new Date(row.bucket_start || row.timestamp).toISOString()
    };
}

function escapeSlack(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function buildAnomalySlack(event) {
    const icon = event.severity === 'Critical' ? ':red_circle:' : ':warning:';
    const host = escapeSlack(event.host?.name);
    const lines = [
        `${icon} *${host}*: ${escapeSlack(event.metricLabel)} anomaly (${escapeSlack(event.severity)})`,
        escapeSlack(event.message)
    ];

    return { text: lines.join('\n') };
}

function buildAnomalyWebhook(event) {
    return {
        source: 'pulseiq',
        event: event.type,
        anomaly_id: event.anomalyId ?? null,
        host: event.host ?? null,
        metric: {
            name: event.metricName ?? null,
            value: event.value ?? null,
            unit: event.unit ?? null,
            baseline_mean: event.baselineMean ?? null,
            baseline_stddev: event.baselineStddev ?? null,
            deviation_score: event.deviationScore ?? null,
            direction: event.direction ?? null
        },
        service: event.service ?? null,
        route: event.route ?? null,
        severity: event.severity ?? null,
        message: event.message ?? null,
        occurred_at: event.occurredAt ?? new Date().toISOString()
    };
}

function buildAnomalyEmail(event) {
    const hostName = event.host?.name || 'unknown host';
    const subject =
        `[PulseIQ] Anomaly (${event.severity || 'Alert'}): ${event.metricLabel} on ${hostName}`;

    const lines = [
        `PulseIQ notification: ${event.type}`,
        '',
        `Host: ${hostName}`,
        `Metric: ${event.metricLabel}`
    ];

    if (event.service) lines.push(`Service: ${event.service}`);
    if (event.route) lines.push(`Route: ${event.route}`);

    lines.push(
        `Value: ${event.valueText} (${event.direction})`,
        `Baseline: ${event.baselineText}`,
        `Deviation: ${Math.round(Math.abs(event.deviationScore) * 10) / 10} sigma`,
        `Severity: ${event.severity}`,
        '',
        `Detected for: ${event.occurredAt}`,
        '',
        'This notification was sent by PulseIQ.'
    );

    return { subject, text: lines.join('\n') };
}

module.exports = {
    ANOMALY_DETECTED,
    isAnomalyEvent,
    buildAnomalyEvent,
    buildAnomalySlack,
    buildAnomalyWebhook,
    buildAnomalyEmail
};
