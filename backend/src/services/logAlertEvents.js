const isLogAlertEvent = event =>
    event?.type === 'LOG_ALERT' || event?.type === 'LOG_RECOVERED';

function buildLogAlertEvent(type, rule, count) {
    const seen = `${count} matching logs in ${rule.window_minutes} min (limit ${rule.threshold})`;

    return {
        type,
        rule: {
            id: rule.id,
            name: rule.name,
            threshold: rule.threshold,
            window_minutes: rule.window_minutes,
            filters: rule.filters
        },
        count,
        message: type === 'LOG_ALERT'
            ? `Log alert "${rule.name}": ${seen}`
            : `Log alert "${rule.name}" recovered: ${seen}`,
        occurredAt: new Date().toISOString()
    };
}

const escapeSlack = text => String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

const buildLogAlertSlack = event => ({
    text: `${event.type === 'LOG_ALERT' ? ':warning:' : ':large_green_circle:'} ${escapeSlack(event.message)}`
});

const buildLogAlertWebhook = event => ({
    source: 'pulseiq',
    event: event.type,
    log_alert: event.rule,
    count: event.count,
    message: event.message,
    occurred_at: event.occurredAt
});

const buildLogAlertEmail = event => ({
    subject: `[PulseIQ] ${event.type === 'LOG_ALERT' ? 'Log alert' : 'Recovered'}: ${event.rule.name}`,
    text: `${event.message}\n\nTime: ${event.occurredAt}`
});

module.exports = {
    isLogAlertEvent,
    buildLogAlertEvent,
    buildLogAlertSlack,
    buildLogAlertWebhook,
    buildLogAlertEmail
};
