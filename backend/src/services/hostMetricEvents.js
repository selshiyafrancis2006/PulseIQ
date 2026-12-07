// Notification events for host metric alert rules (CPU, memory, disk, network).
//
// notification.service.js hands any event whose type starts with HOST_METRIC_
// to the builders in this file, so the existing Slack, webhook and email
// channels can carry host alerts without changing how monitors are notified.

const HOST_METRIC_ALERT = 'HOST_METRIC_ALERT';
const HOST_METRIC_RECOVERED = 'HOST_METRIC_RECOVERED';
// A metric stopped arriving while its host is still online, and its return.
const HOST_METRIC_NO_DATA = 'HOST_METRIC_NO_DATA';
const HOST_METRIC_DATA_RESUMED = 'HOST_METRIC_DATA_RESUMED';

const { getMetric } = require('../config/metricRegistry');

function isHostMetricEvent(event) {
    return Boolean(
        event &&
        typeof event.type === 'string' &&
        event.type.startsWith('HOST_METRIC_')
    );
}

function formatValue(value, unit) {
    const number = Number(value);

    if (!Number.isFinite(number)) return 'n/a';

    return `${Math.round(number * 100) / 100}${unit}`;
}

function formatSpan(totalSeconds) {
    const seconds = Math.max(0, Math.round(Number(totalSeconds) || 0));

    if (seconds < 60) return `${seconds}s`;

    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m`;

    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ${minutes % 60}m`;

    return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

// Builds the event object that notifyUser() sends.
//
// Optional flags on an alert:
//   escalated      the open alert just rose from Warning to Critical
//   reminder       the alert is still open and the re-notify interval passed
//   firingSeconds  how long it has been open (reminders)
// A no-data event carries noDataMinutes instead of a threshold comparison.
function buildHostMetricEvent({
    type,
    host,
    rule,
    value,
    severity,
    escalated = false,
    reminder = false,
    firingSeconds = null,
    noDataMinutes = null
}) {
    const metric = getMetric(rule.metric_name);
    const label = metric?.label || rule.metric_name;
    const unit = metric?.unit
        ? (metric.unit === '%' ? '%' : ` ${metric.unit}`)
        : '';

    const isAlert = type === HOST_METRIC_ALERT;
    const isNoData = type === HOST_METRIC_NO_DATA;
    const isResumed = type === HOST_METRIC_DATA_RESUMED;
    const valueText = formatValue(value, unit);
    const thresholdText = formatValue(rule.threshold, unit);

    let message;

    if (isNoData) {
        message = `${label} has sent no data for ${noDataMinutes} minutes ` +
            `while ${host.name} is still online`;
    } else if (isResumed) {
        message = `${label} is reporting again`;
    } else if (isAlert && reminder) {
        message = `${label} is still ${valueText} after ` +
            `${formatSpan(firingSeconds)} (rule: ${rule.operator} ${thresholdText})`;
    } else if (isAlert && escalated) {
        message = `${label} escalated to ${severity}: ${valueText} ` +
            `(rule: ${rule.operator} ${thresholdText})`;
    } else if (isAlert) {
        message = `${label} is ${valueText} (rule: ${rule.operator} ${thresholdText})`;
    } else {
        message = `${label} is back to normal at ${valueText}`;
    }

    const event = {
        type,
        host: { id: host.id, name: host.name },
        metricName: rule.metric_name,
        metricLabel: label,
        operator: rule.operator,
        value: Number(value),
        threshold: Number(rule.threshold),
        valueText,
        thresholdText,
        severity: isAlert || isNoData ? severity : null,
        message,
        occurredAt: new Date().toISOString()
    };

    if (escalated) event.escalated = true;
    if (reminder) {
        event.reminder = true;
        event.firingSeconds = Number(firingSeconds) || 0;
    }
    if (isNoData || isResumed) event.noDataMinutes = Number(noDataMinutes);

    return event;
}

function escapeSlack(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function buildHostMetricSlack(event) {
    const host = escapeSlack(event.host?.name);
    const metric = escapeSlack(event.metricLabel);
    const lines = [];

    if (event.type === HOST_METRIC_ALERT) {
        const icon = event.severity === 'Critical'
            ? ':red_circle:'
            : ':warning:';
        const note = event.reminder
            ? ' - still firing'
            : event.escalated ? ' - escalated' : '';

        lines.push(
            `${icon} *${host}*: ${metric} alert (${escapeSlack(event.severity)})${note}`
        );
        lines.push(
            `${metric}: ${escapeSlack(event.valueText)} ` +
            `(rule: ${escapeSlack(event.operator)} ${escapeSlack(event.thresholdText)})`
        );
        if (event.reminder) {
            lines.push(`Firing for ${formatSpan(event.firingSeconds)}`);
        }
    } else if (event.type === HOST_METRIC_NO_DATA) {
        lines.push(`:warning: *${host}*: ${metric} has stopped reporting`);
        lines.push(escapeSlack(event.message));
    } else if (event.type === HOST_METRIC_DATA_RESUMED) {
        lines.push(`:large_green_circle: *${host}*: ${metric} is reporting again`);
    } else {
        lines.push(`:large_green_circle: *${host}*: ${metric} recovered`);
        lines.push(`${metric} is back to normal at ${escapeSlack(event.valueText)}`);
    }

    return { text: lines.join('\n') };
}

function buildHostMetricWebhook(event) {
    return {
        source: 'pulseiq',
        event: event.type,
        host: event.host ?? null,
        metric: {
            name: event.metricName ?? null,
            value: event.value ?? null,
            threshold: event.threshold ?? null,
            operator: event.operator ?? null
        },
        severity: event.severity ?? null,
        message: event.message ?? null,
        reminder: event.reminder === true,
        escalated: event.escalated === true,
        no_data_minutes: event.noDataMinutes ?? null,
        occurred_at: event.occurredAt ?? new Date().toISOString()
    };
}

function buildHostMetricEmail(event) {
    const hostName = event.host?.name || 'unknown host';
    const metric = event.metricLabel || 'Metric';

    let subject;

    if (event.type === HOST_METRIC_ALERT) {
        const note = event.reminder
            ? ' (still firing)'
            : event.escalated ? ' (escalated)' : '';
        subject = `[PulseIQ] ${event.severity || 'Alert'}: ${metric} on ${hostName}${note}`;
    } else if (event.type === HOST_METRIC_NO_DATA) {
        subject = `[PulseIQ] No data: ${metric} on ${hostName}`;
    } else if (event.type === HOST_METRIC_DATA_RESUMED) {
        subject = `[PulseIQ] Data resumed: ${metric} on ${hostName}`;
    } else {
        subject = `[PulseIQ] Recovered: ${metric} on ${hostName}`;
    }

    const lines = [
        `PulseIQ notification: ${event.type}`,
        '',
        `Host: ${hostName}`,
        `Metric: ${metric}`
    ];

    if (event.type === HOST_METRIC_ALERT) {
        lines.push(
            `Current value: ${event.valueText}`,
            `Rule: ${event.operator} ${event.thresholdText}`,
            `Severity: ${event.severity}`
        );
        if (event.reminder) {
            lines.push(`Firing for: ${formatSpan(event.firingSeconds)}`);
        }
    } else if (
        event.type === HOST_METRIC_NO_DATA ||
        event.type === HOST_METRIC_DATA_RESUMED
    ) {
        lines.push(`Message: ${event.message}`);
        if (event.type === HOST_METRIC_NO_DATA && event.severity) {
            lines.push(`Severity: ${event.severity}`);
        }
    } else {
        lines.push(`Current value: ${event.valueText}`);
    }

    lines.push(
        '',
        `Occurred at: ${event.occurredAt || new Date().toISOString()}`,
        '',
        'This notification was sent by PulseIQ.'
    );

    return { subject, text: lines.join('\n') };
}

module.exports = {
    HOST_METRIC_ALERT,
    HOST_METRIC_RECOVERED,
    HOST_METRIC_NO_DATA,
    HOST_METRIC_DATA_RESUMED,
    isHostMetricEvent,
    buildHostMetricEvent,
    buildHostMetricSlack,
    buildHostMetricWebhook,
    buildHostMetricEmail
};