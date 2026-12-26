const PROCESS_ALERT = 'PROCESS_ALERT';
const PROCESS_RECOVERED = 'PROCESS_RECOVERED';

function isProcessAlertEvent(event) {
    return event?.type === PROCESS_ALERT ||
        event?.type === PROCESS_RECOVERED;
}

function buildProcessAlertEvent(change, hostName) {
    const recovered = change.kind === 'recovered';
    const process = {
        name: change.processName,
        pid: change.pid,
        startedAt: change.startedAt ?? null,
        metric: change.metricName,
        value: change.value,
        threshold: change.threshold,
        operator: change.operator
    };

    const subject = `${change.processName} (PID ${change.pid})`;
    let message = `${subject} exceeded its ${change.metricName} threshold on ${hostName}`;

    if (change.delayed) {
        message += ' (it started during a maintenance window)';
    }

    if (recovered) {
        message = change.reason === 'exited'
            ? `${subject} exited on ${hostName}; its alert is resolved`
            : `${subject} recovered on ${hostName}`;
    }

    return {
        type: recovered ? PROCESS_RECOVERED : PROCESS_ALERT,
        host: { id: change.hostId, name: hostName },
        process,
        severity: recovered ? null : change.severity,
        message,
        occurredAt: new Date().toISOString()
    };
}

function buildProcessAlertSlack(event) {
    const recovered = event.type === PROCESS_RECOVERED;
    const process = event.process || {};
    const emoji = recovered
        ? ':large_green_circle:'
        : event.severity === 'Critical' ? ':red_circle:' : ':warning:';

    return {
        text: `${emoji} *${event.host?.name || 'Unknown host'}* — ${recovered ? 'Process recovered' : 'Process alert'}\n` +
            `${process.name || 'Unknown process'} (PID ${process.pid ?? 'unknown'})\n` +
            `${process.metric || 'Metric'}: ${process.value ?? '—'} ${process.operator || ''} ${process.threshold ?? '—'}`
    };
}

function buildProcessAlertWebhook(event) {
    return {
        source: 'pulseiq',
        event: event.type,
        host: event.host ?? null,
        process: {
            name: event.process?.name ?? null,
            pid: event.process?.pid ?? null,
            started_at: event.process?.startedAt ?? null,
            metric: event.process?.metric ?? null,
            value: event.process?.value ?? null,
            threshold: event.process?.threshold ?? null,
            operator: event.process?.operator ?? null
        },
        severity: event.severity ?? null,
        message: event.message ?? null,
        occurred_at: event.occurredAt ?? new Date().toISOString()
    };
}

function buildProcessAlertEmail(event) {
    const recovered = event.type === PROCESS_RECOVERED;
    const process = event.process || {};
    const hostName = event.host?.name || 'Unknown host';

    return {
        subject: `[PulseIQ] ${recovered ? 'Process recovered' : `${event.severity || 'Warning'} process alert`}: ${process.name || 'Unknown process'} on ${hostName}`,
        text: [
            event.message,
            `Host: ${hostName}`,
            `Process: ${process.name || 'Unknown process'}`,
            `PID: ${process.pid ?? 'unknown'}`,
            `Metric: ${process.metric || 'unknown'}`,
            `Value: ${process.value ?? '—'}`,
            `Threshold: ${process.operator || ''} ${process.threshold ?? '—'}`
        ].join('\n')
    };
}

module.exports = {
    PROCESS_ALERT,
    PROCESS_RECOVERED,
    isProcessAlertEvent,
    buildProcessAlertEvent,
    buildProcessAlertSlack,
    buildProcessAlertWebhook,
    buildProcessAlertEmail
};