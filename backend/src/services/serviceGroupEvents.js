const SERVICE_GROUP_ALERT = 'SERVICE_GROUP_ALERT';
const SERVICE_GROUP_RECOVERED = 'SERVICE_GROUP_RECOVERED';

const isServiceGroupEvent = event =>
    event?.type === SERVICE_GROUP_ALERT ||
    event?.type === SERVICE_GROUP_RECOVERED;

function buildServiceGroupEvent(group, affected) {
    const recovered = group.status === 'Healthy';
    const message = recovered
        ? `Service "${group.name}" is healthy again`
        : `Service "${group.name}" is ${group.status}` +
            (affected.length ? `: ${affected.join(', ')}` : '');

    return {
        type: recovered ? SERVICE_GROUP_RECOVERED : SERVICE_GROUP_ALERT,
        group: { id: group.id, name: group.name, status: group.status },
        affected,
        message,
        occurredAt: new Date().toISOString()
    };
}

const escapeSlack = text => String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

function buildServiceGroupSlack(event) {
    const emoji = event.type === SERVICE_GROUP_RECOVERED
        ? ':large_green_circle:'
        : event.group.status === 'Down' ? ':red_circle:' : ':warning:';

    return { text: `${emoji} ${escapeSlack(event.message)}` };
}

function buildServiceGroupWebhook(event) {
    return {
        source: 'pulseiq',
        event: event.type,
        service_group: event.group,
        affected: event.affected,
        message: event.message,
        occurred_at: event.occurredAt
    };
}

function buildServiceGroupEmail(event) {
    return {
        subject: `[PulseIQ] ${event.group.status}: ${event.group.name}`,
        text: `${event.message}\n\nTime: ${event.occurredAt}`
    };
}

module.exports = {
    isServiceGroupEvent,
    buildServiceGroupEvent,
    buildServiceGroupSlack,
    buildServiceGroupWebhook,
    buildServiceGroupEmail
};
