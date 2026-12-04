const { isDeepStrictEqual } = require('node:util');
const { checkHttp } = require('./httpCheck.service');
const { classifyCheckError } = require('./checkError.service');

const MAX_STEPS = 10;
const MAX_TIMEOUT_MS = 30_000;
const DEFAULT_STEP_TIMEOUT_MS = 10_000;
// Hard limit for a whole run, whatever the individual step timeouts add up to.
const MAX_RUN_MS = 60_000;
const VARIABLE_PATTERN = /\{\{([A-Za-z][A-Za-z0-9_]*)\}\}/g;
const WHOLE_VARIABLE_PATTERN = /^\{\{([A-Za-z][A-Za-z0-9_]*)\}\}$/;

// Unknown fields are rejected so a typo such as `assertion` or
// `statusCode` cannot silently disable a check.
const STEP_FIELDS = new Set([
    'name', 'method', 'url', 'headers', 'body',
    'timeout_ms', 'assertions', 'extract'
]);
const ASSERTION_FIELDS = new Set(['status', 'body']);
const MAX_URL_LENGTH = 2048;

// Fixed, safe descriptions. Raw error text can contain URLs, hostnames or
// credentials, so it is never stored; only these strings are.
const FAILURE_MESSAGES = {
    TIMEOUT: 'Step timed out',
    RUN_LIMIT: 'Run time limit exceeded',
    DNS: 'The hostname could not be resolved',
    BLOCKED_ADDRESS: 'The URL points to a blocked or non-public address',
    INVALID_URL: 'The URL is not valid',
    CONNECTION_REFUSED: 'The target server refused the connection',
    TLS: 'The secure connection failed',
    TOO_MANY_REDIRECTS: 'The request exceeded the redirect limit',
    REDIRECT_BLOCKED: 'A redirect was blocked to protect the request body',
    RESPONSE_TOO_LARGE: 'The response exceeded the size limit',
    SECRET_CONFLICT: 'An extraction would overwrite a secret variable',
    REQUEST_FAILED: 'Request or step processing failed'
};

function unknownField(object, allowed) {
    return Object.keys(object).find(key => !allowed.has(key));
}

function withDeadline(promise, ms) {
    let timer;

    const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
            const error = new Error('Step timed out');
            error.code = 'API_TEST_TIMEOUT';
            reject(error);
        }, ms);
    });

    return Promise.race([Promise.resolve(promise), deadline])
        .finally(() => clearTimeout(timer));
}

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

function lookupVariable(variables, name) {
    const replacement = Object.prototype.hasOwnProperty.call(variables, name)
        ? variables[name]
        : undefined;

    if (replacement === null || replacement === undefined) {
        const error = new Error('A referenced variable is unavailable');
        error.code = 'API_TEST_MISSING_VARIABLE';
        // Variable names match [A-Za-z][A-Za-z0-9_]*, so they are safe to show.
        error.variableName = name;
        throw error;
    }

    return replacement;
}

// With preserveType, a string that is exactly "{{name}}" is replaced by the
// variable's own value (number, boolean, object...) instead of its text.
// Used for expected values so `"id": "{{id}}"` compares 42 with 42.
function interpolate(value, variables, { preserveType = false } = {}) {
    if (typeof value === 'string') {
        if (preserveType) {
            const whole = WHOLE_VARIABLE_PATTERN.exec(value);

            if (whole) {
                return lookupVariable(variables, whole[1]);
            }
        }

        return value.replace(VARIABLE_PATTERN, (match, name) => {
            const replacement = lookupVariable(variables, name);

            return typeof replacement === 'object'
                ? JSON.stringify(replacement)
                : String(replacement);
        });
    }

    if (Array.isArray(value)) {
        return value.map(item => interpolate(item, variables, { preserveType }));
    }

    if (value && typeof value === 'object') {
        return Object.fromEntries(
            Object.entries(value).map(([key, item]) => [
                key,
                interpolate(item, variables, { preserveType })
            ])
        );
    }

    return value;
}

// Turns any thrown error into a safe { type, message } pair.
function describeFailure(error) {
    const code = error?.code;
    const text = String(error?.message || '');

    if (code === 'API_TEST_MISSING_VARIABLE') {
        return {
            type: 'MISSING_VARIABLE',
            message: `Variable "${error.variableName}" is not defined`
        };
    }

    if (code === 'API_TEST_RUN_LIMIT') {
        return { type: 'RUN_LIMIT', message: FAILURE_MESSAGES.RUN_LIMIT };
    }

    if (code === 'API_TEST_SECRET_CONFLICT') {
        return { type: 'SECRET_CONFLICT', message: FAILURE_MESSAGES.SECRET_CONFLICT };
    }

    if (code === 'API_TEST_TIMEOUT') {
        return { type: 'TIMEOUT', message: FAILURE_MESSAGES.TIMEOUT };
    }

    let type;

    if (/non-public IP|hostname is not allowed|disallowed URL/i.test(text)) {
        type = 'BLOCKED_ADDRESS';
    } else if (/invalid monitor URL|invalid redirect URL/i.test(text)) {
        type = 'INVALID_URL';
    } else if (/redirect would send the request body/i.test(text)) {
        type = 'REDIRECT_BLOCKED';
    } else {
        type = classifyCheckError(error).errorType;
    }

    return FAILURE_MESSAGES[type]
        ? { type, message: FAILURE_MESSAGES[type] }
        : { type: 'REQUEST_FAILED', message: FAILURE_MESSAGES.REQUEST_FAILED };
}

// Checks that a step URL is an http(s) URL without credentials. A variable
// may stand in for any part, so placeholders are replaced before parsing; a
// URL that starts with a variable ("{{baseUrl}}/users") is accepted as is.
function isValidStepUrl(value) {
    const trimmed = value.trim();

    if (trimmed.length > MAX_URL_LENGTH) return false;
    if (trimmed.startsWith('{{')) return true;

    try {
        const parsed = new URL(trimmed.replace(VARIABLE_PATTERN, 'x'));

        return ['http:', 'https:'].includes(parsed.protocol) &&
            !parsed.username &&
            !parsed.password;
    } catch {
        return false;
    }
}

// The URL as shown in results: no credentials, query string or fragment,
// and any secret value masked.
function displayUrl(value, secretValues) {
    try {
        const parsed = new URL(value);
        let shown = `${parsed.origin}${parsed.pathname}`;

        for (const secret of secretValues) {
            if (secret) shown = shown.split(secret).join('***');
        }

        return shown.slice(0, 300);
    } catch {
        return null;
    }
}

function validateTest(apiTest) {
    if (!apiTest || !Array.isArray(apiTest.steps)) {
        throw new Error('steps must be an array');
    }

    if (apiTest.steps.length < 1 || apiTest.steps.length > MAX_STEPS) {
        throw new Error(`steps must contain between 1 and ${MAX_STEPS} steps`);
    }

    for (const [index, step] of apiTest.steps.entries()) {
        if (!step || typeof step !== 'object' || Array.isArray(step)) {
            throw new Error(`Step ${index + 1} must be an object`);
        }

        const extraField = unknownField(step, STEP_FIELDS);

        if (extraField !== undefined) {
            throw new Error(
                `Step ${index + 1} has an unknown field "${extraField.slice(0, 50)}"`
            );
        }

        if (typeof step.url !== 'string' || !step.url.trim()) {
            throw new Error(`Step ${index + 1} requires a URL`);
        }

        if (!isValidStepUrl(step.url)) {
            throw new Error(
                `Step ${index + 1} URL must be a valid http or https URL`
            );
        }

        if (
            typeof step.method !== 'string' ||
            !/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/i.test(step.method)
        ) {
            throw new Error(`Step ${index + 1} has an unsupported HTTP method`);
        }

        if (
            step.timeout_ms !== undefined &&
            (!Number.isInteger(step.timeout_ms) ||
                step.timeout_ms < 1 ||
                step.timeout_ms > MAX_TIMEOUT_MS)
        ) {
            throw new Error(
                `Step ${index + 1} timeout_ms must be between 1 and ${MAX_TIMEOUT_MS}`
            );
        }

        if (
            step.headers !== undefined &&
            (!step.headers || typeof step.headers !== 'object' ||
                Array.isArray(step.headers))
        ) {
            throw new Error(`Step ${index + 1} headers must be an object`);
        }

        if (
            step.assertions !== undefined &&
            (!step.assertions || typeof step.assertions !== 'object' ||
                Array.isArray(step.assertions))
        ) {
            throw new Error(`Step ${index + 1} assertions must be an object`);
        }

        if (step.assertions) {
            const extraAssertion = unknownField(step.assertions, ASSERTION_FIELDS);

            if (extraAssertion !== undefined) {
                throw new Error(
                    `Step ${index + 1} has an unknown assertion "${extraAssertion.slice(0, 50)}"`
                );
            }
        }

        if (
            step.assertions?.status !== undefined &&
            (!Number.isInteger(step.assertions.status) ||
                step.assertions.status < 100 ||
                step.assertions.status > 599)
        ) {
            throw new Error(`Step ${index + 1} has an invalid expected status`);
        }

        if (
            step.assertions?.body !== undefined &&
            (!step.assertions.body ||
                typeof step.assertions.body !== 'object' ||
                Array.isArray(step.assertions.body))
        ) {
            throw new Error(`Step ${index + 1} body assertions must be an object`);
        }

        if (
            step.extract !== undefined &&
            (!step.extract || typeof step.extract !== 'object' ||
                Array.isArray(step.extract))
        ) {
            throw new Error(`Step ${index + 1} extract must be an object`);
        }

        if (step.extract) {
            for (const [name, path] of Object.entries(step.extract)) {
                if (
                    !/^[A-Za-z][A-Za-z0-9_]*$/.test(name) ||
                    typeof path !== 'string' ||
                    !path.trim()
                ) {
                    throw new Error(`Step ${index + 1} has an invalid extraction`);
                }
            }
        }
    }
}

// options.secrets: { NAME: plainValue } decrypted by the caller. They act as
// variables from the first step on, are never overwritten by extractions and
// are masked in anything this function returns.
async function runApiTest(apiTest, { secrets = {} } = {}) {
    validateTest(apiTest);

    const variables = Object.create(null);
    const secretNames = new Set(Object.keys(secrets));
    const secretValues = Object.values(secrets).filter(
        value => typeof value === 'string' && value.length > 0
    );

    Object.assign(variables, secrets);
    const results = [];
    const startedAt = Date.now();
    const runDeadline = startedAt + MAX_RUN_MS;
    let failedStep = null;

    for (const [index, step] of apiTest.steps.entries()) {
        const stepStartedAt = Date.now();
        const result = {
            step: index + 1,
            name: typeof step.name === 'string'
                ? step.name.slice(0, 100)
                : `Step ${index + 1}`,
            method: typeof step.method === 'string'
                ? step.method.toUpperCase()
                : null,
            url: null,
            statusCode: null,
            responseTimeMs: null,
            durationMs: 0,
            passed: false,
            assertions: []
        };

        try {
            const runRemainingMs = runDeadline - Date.now();

            if (runRemainingMs <= 0) {
                const error = new Error('Run time limit exceeded');
                error.code = 'API_TEST_RUN_LIMIT';
                throw error;
            }

            const ownTimeoutMs = step.timeout_ms || DEFAULT_STEP_TIMEOUT_MS;
            const runLimited = runRemainingMs < ownTimeoutMs;
            const stepTimeoutMs = Math.max(
                1,
                Math.ceil(Math.min(ownTimeoutMs, runRemainingMs))
            );

            const request = {
                url: interpolate(step.url, variables),
                method: step.method.toUpperCase(),
                headers: interpolate(step.headers || {}, variables),
                body: step.body === undefined
                    ? undefined
                    : interpolate(step.body, variables),
                timeout_ms: stepTimeoutMs
            };

            result.url = displayUrl(request.url, secretValues);

            // checkHttp validates and pins every outbound destination,
            // including redirects. Do not replace its production validator.
            let response;

            try {
                response = await withDeadline(checkHttp(request), stepTimeoutMs);
            } catch (error) {
                if (
                    runLimited &&
                    (error?.code === 'API_TEST_TIMEOUT' ||
                        error?.code === 'ETIMEDOUT')
                ) {
                    error.code = 'API_TEST_RUN_LIMIT';
                }

                throw error;
            }

            result.statusCode = response.statusCode;
            result.responseTimeMs = Number.isFinite(response.responseTimeMs)
                ? Math.round(response.responseTimeMs)
                : null;

            let responseBody = null;
            let parsedJson = false;

            if (typeof response.body === 'string') {
                try {
                    responseBody = JSON.parse(response.body);
                    parsedJson = true;
                } catch {
                    responseBody = response.body;
                }
            }

            let stepPassed = true;

            if (step.assertions?.status !== undefined) {
                const passed = response.statusCode === step.assertions.status;

                result.assertions.push({
                    type: 'status',
                    passed,
                    expected: step.assertions.status,
                    actual: response.statusCode
                });

                if (!passed) stepPassed = false;
            } else {
                // No explicit status expectation: a step only passes on 2xx,
                // so a 500 with no assertions can no longer pass.
                const passed =
                    response.statusCode >= 200 && response.statusCode < 300;

                result.assertions.push({
                    type: 'status',
                    implicit: true,
                    passed,
                    expected: '2xx',
                    actual: response.statusCode
                });

                if (!passed) stepPassed = false;
            }

            if (step.assertions?.body !== undefined) {
                // Expected values may reference variables; keep their type.
                const expectedBody = interpolate(
                    step.assertions.body,
                    variables,
                    { preserveType: true }
                );

                for (const [path, expected] of Object.entries(expectedBody)) {
                    const actual = parsedJson
                        ? getPath(responseBody, path)
                        : { found: false };

                    // Deep equality: object key order does not matter.
                    const passed = actual.found &&
                        isDeepStrictEqual(actual.value, expected);

                    // Body values can hold secrets, so only the reason is
                    // recorded, never the expected or actual value.
                    result.assertions.push({
                        type: 'body',
                        path,
                        passed,
                        ...(passed
                            ? {}
                            : {
                                reason: !parsedJson
                                    ? 'response_not_json'
                                    : !actual.found
                                        ? 'not_found'
                                        : 'mismatch'
                            })
                    });

                    if (!passed) stepPassed = false;
                }
            }

            const pendingVariables = Object.create(null);

            if (step.extract) {
                for (const [name, path] of Object.entries(step.extract)) {
                    const extracted = parsedJson
                        ? getPath(responseBody, path)
                        : { found: false };

                    if (!extracted.found) {
                        result.assertions.push({
                            type: 'extract',
                            path,
                            passed: false,
                            reason: parsedJson ? 'not_found' : 'response_not_json'
                        });
                        stepPassed = false;
                        break;
                    }

                    if (secretNames.has(name)) {
                        const conflict = new Error('Extraction conflicts with a secret');
                        conflict.code = 'API_TEST_SECRET_CONFLICT';
                        throw conflict;
                    }

                    // Stage values until every assertion and extraction passes.
                    pendingVariables[name] = extracted.value;
                }
            }

            result.passed = stepPassed;

            if (result.passed) {
                Object.assign(variables, pendingVariables);
            }
        } catch (error) {
            // Do not persist raw errors: they can contain URLs or secrets.
            // Only fixed, safe messages are stored.
            const failure = describeFailure(error);

            result.errorType = failure.type;
            result.error = failure.message;
            result.passed = false;
        }

        result.durationMs = Date.now() - stepStartedAt;
        results.push(result);

        if (!result.passed) {
            failedStep = index + 1;
            break;
        }
    }

    return {
        status: failedStep === null ? 'passed' : 'failed',
        failedStep,
        durationMs: Date.now() - startedAt,
        results
    };
}

module.exports = { runApiTest, validateTest, describeFailure, MAX_RUN_MS };


