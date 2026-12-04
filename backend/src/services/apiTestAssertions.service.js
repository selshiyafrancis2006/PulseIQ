const { isDeepStrictEqual } = require('node:util');

// Assertions added on top of `status` and `body`. Response header and body
// values can hold secrets, so results record only a reason, never a value.

const MAX_RESPONSE_TIME_MS = 60_000;

const isPlainObject = value =>
    Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const isStatusCode = value =>
    Number.isInteger(value) && value >= 100 && value <= 599;

const ASSERTION_FIELDS = new Set([
    'status', 'body', 'body_contains', 'body_exists',
    'headers', 'headers_contain', 'headers_exist',
    'text_contains', 'max_response_time_ms'
]);

function getPath(value, path) {
    if (typeof path !== 'string' || !path.trim()) {
        return { found: false };
    }

    let current = value;

    for (const part of path.split('.')) {
        if (
            current === null ||
            current === undefined ||
            !Object.prototype.hasOwnProperty.call(Object(current), part)
        ) {
            return { found: false };
        }

        current = current[part];
    }

    return { found: true, value: current };
}

// Returns an error message (without the "Step N" prefix) or null.
function validateAssertions(assertions) {
    const unknown = Object.keys(assertions).find(key => !ASSERTION_FIELDS.has(key));

    if (unknown !== undefined) {
        return `has an unknown assertion "${unknown.slice(0, 50)}"`;
    }

    const { status, max_response_time_ms: maxTime, text_contains: text } = assertions;

    if (status !== undefined && !isStatusCode(status)) {
        const isRange = isPlainObject(status) &&
            Object.keys(status).every(key => key === 'min' || key === 'max') &&
            isStatusCode(status.min) &&
            isStatusCode(status.max) &&
            status.min <= status.max;

        if (!isRange) return 'has an invalid expected status';
    }

    for (const key of [
        'body', 'body_contains', 'body_exists',
        'headers', 'headers_contain', 'headers_exist'
    ]) {
        if (assertions[key] !== undefined && !isPlainObject(assertions[key])) {
            return `${key.replace('_', ' ')} assertions must be an object`;
        }
    }

    for (const key of ['body_exists', 'headers_exist']) {
        if (Object.values(assertions[key] || {}).some(item => typeof item !== 'boolean')) {
            return `${key} values must be true or false`;
        }
    }

    for (const key of ['headers', 'headers_contain']) {
        if (Object.values(assertions[key] || {}).some(item => typeof item !== 'string')) {
            return `${key} values must be strings`;
        }
    }

    if (text !== undefined && (typeof text !== 'string' || !text)) {
        return 'text_contains must be a non-empty string';
    }

    if (
        maxTime !== undefined &&
        (!Number.isInteger(maxTime) || maxTime < 1 || maxTime > MAX_RESPONSE_TIME_MS)
    ) {
        return `max_response_time_ms must be between 1 and ${MAX_RESPONSE_TIME_MS}`;
    }

    return null;
}

function statusAssertion(expected, actual) {
    // No explicit expectation: only 2xx passes.
    if (expected === undefined) {
        return {
            type: 'status',
            implicit: true,
            passed: actual >= 200 && actual < 300,
            expected: '2xx',
            actual
        };
    }

    if (typeof expected === 'number') {
        return { type: 'status', passed: actual === expected, expected, actual };
    }

    return {
        type: 'status',
        passed: actual >= expected.min && actual <= expected.max,
        expected: `${expected.min}-${expected.max}`,
        actual
    };
}

// A string contains a substring; an array contains an element.
function contains(actual, expected) {
    if (typeof actual === 'string') {
        return typeof expected !== 'object' && actual.includes(String(expected));
    }

    if (Array.isArray(actual)) {
        return actual.some(item => isDeepStrictEqual(item, expected));
    }

    return false;
}

const outcome = (type, target, reason) => ({
    type,
    ...target,
    passed: !reason,
    ...(reason ? { reason } : {})
});

function headerValue(headers, name) {
    const wanted = name.toLowerCase();
    const key = Object.keys(headers || {}).find(item => item.toLowerCase() === wanted);

    if (key === undefined) return undefined;

    const value = headers[key];
    return Array.isArray(value) ? value.join(', ') : String(value);
}

// expected: assertions with variables already substituted.
// context: { statusCode, responseTimeMs, headers, rawBody, body, parsedJson }
function evaluateAssertions(expected, context) {
    const results = [statusAssertion(expected.status, context.statusCode)];

    if (expected.max_response_time_ms !== undefined) {
        const actual = context.responseTimeMs;

        results.push({
            type: 'response_time',
            passed: actual !== null && actual <= expected.max_response_time_ms,
            expected: expected.max_response_time_ms,
            actual
        });
    }

    const headerChecks = [
        ['header', expected.headers, (actual, value) =>
            actual === undefined ? 'not_found' : actual === value ? null : 'mismatch'],
        ['header_contains', expected.headers_contain, (actual, value) =>
            actual === undefined ? 'not_found' : actual.includes(value) ? null : 'mismatch'],
        ['header_exists', expected.headers_exist, (actual, value) =>
            (actual !== undefined) === value ? null : value ? 'not_found' : 'unexpected']
    ];

    for (const [type, checks, reasonFor] of headerChecks) {
        for (const [name, value] of Object.entries(checks || {})) {
            results.push(outcome(
                type,
                { name },
                reasonFor(headerValue(context.headers, name), value)
            ));
        }
    }

    if (expected.text_contains !== undefined) {
        results.push(outcome(
            'text_contains',
            {},
            context.rawBody.includes(expected.text_contains) ? null : 'mismatch'
        ));
    }

    const find = path => context.parsedJson
        ? getPath(context.body, path)
        : { found: false };
    const missing = () => context.parsedJson ? 'not_found' : 'response_not_json';

    for (const [path, value] of Object.entries(expected.body || {})) {
        const actual = find(path);

        // Deep equality: object key order does not matter.
        results.push(outcome(
            'body',
            { path },
            !actual.found
                ? missing()
                : isDeepStrictEqual(actual.value, value) ? null : 'mismatch'
        ));
    }

    for (const [path, value] of Object.entries(expected.body_contains || {})) {
        const actual = find(path);

        results.push(outcome(
            'body_contains',
            { path },
            !actual.found
                ? missing()
                : contains(actual.value, value) ? null : 'mismatch'
        ));
    }

    for (const [path, shouldExist] of Object.entries(expected.body_exists || {})) {
        // "Does not exist" cannot be proven about a response that is not JSON.
        let reason = null;

        if (!context.parsedJson) {
            reason = 'response_not_json';
        } else if (find(path).found !== shouldExist) {
            reason = shouldExist ? 'not_found' : 'unexpected';
        }

        results.push(outcome('body_exists', { path }, reason));
    }

    return results;
}

module.exports = {
    ASSERTION_FIELDS,
    getPath,
    validateAssertions,
    evaluateAssertions
};
