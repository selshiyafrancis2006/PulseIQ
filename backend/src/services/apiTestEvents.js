const API_TEST_FAILED = 'API_TEST_FAILED';
const API_TEST_RECOVERED = 'API_TEST_RECOVERED';

const escapeSlack = text => String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

function isApiTestEvent(event) {
    return event?.type === API_TEST_FAILED || event?.type === API_TEST_RECOVERED;
}

// Only fixed text, numbers and names the user chose. No URLs, headers or
// response values, which may contain secrets.
function failureReason(step) {
    if (!step) return null;
    if (step.error) return step.error;

    const assertion = (step.assertions || []).find(item => !item.passed);
    if (!assertion) return null;

    if (assertion.type === 'status' || assertion.type === 'response_time') {
        const label = assertion.type === 'status' ? 'Status' : 'Response time (ms)';
        return `${label}: expected ${assertion.expected}, got ${assertion.actual}`;
    }

    const target = assertion.path ?? assertion.name;
    return `${assertion.type} check failed${target ? ` for "${target}"` : ''}`;
}

function buildApiTestEvent({ recovered, test, run, failures }) {
    const step = (run.results || []).find(item => !item.passed);

    return {
        type: recovered ? API_TEST_RECOVERED : API_TEST_FAILED,
        apiTest: { id: test.id, name: test.name },
        failedStep: recovered ? null : step?.step ?? null,
        stepName: recovered ? null : step?.name ?? null,
        message: recovered ? null : failureReason(step),
        consecutiveFailures: recovered ? null : failures,
        occurredAt: new Date().toISOString()
    };
}

const headline = event => event.type === API_TEST_RECOVERED
    ? 'recovered'
    : 'is FAILING';

function detailLines(event) {
    const lines = [];

    if (event.failedStep) {
        lines.push(`Failed step: ${event.failedStep}${event.stepName ? ` (${event.stepName})` : ''}`);
    }
    if (event.message) lines.push(`Reason: ${event.message}`);
    if (event.consecutiveFailures > 1) {
        lines.push(`Consecutive failures: ${event.consecutiveFailures}`);
    }

    return lines;
}

function buildApiTestSlack(event) {
    const emoji = event.type === API_TEST_RECOVERED
        ? ':large_green_circle:'
        : ':red_circle:';

    return {
        text: [
            `${emoji} API test *${escapeSlack(event.apiTest.name)}* ${headline(event)}`,
            ...detailLines(event).map(escapeSlack)
        ].join('\n')
    };
}

function buildApiTestWebhook(event) {
    return {
        source: 'pulseiq',
        event: event.type,
        api_test: event.apiTest,
        failed_step: event.failedStep,
        step_name: event.stepName,
        message: event.message,
        consecutive_failures: event.consecutiveFailures,
        occurred_at: event.occurredAt
    };
}

function buildApiTestEmail(event) {
    const title = event.type === API_TEST_RECOVERED ? 'recovered' : 'failing';

    return {
        subject: `[PulseIQ] API test ${title}: ${event.apiTest.name}`,
        text: [
            `API test "${event.apiTest.name}" ${headline(event)}.`,
            ...detailLines(event),
            '',
            `Occurred at: ${event.occurredAt}`,
            '',
            'This notification was sent by PulseIQ.'
        ].join('\n')
    };
}

module.exports = {
    API_TEST_FAILED,
    API_TEST_RECOVERED,
    isApiTestEvent,
    buildApiTestEvent,
    buildApiTestSlack,
    buildApiTestWebhook,
    buildApiTestEmail
};
