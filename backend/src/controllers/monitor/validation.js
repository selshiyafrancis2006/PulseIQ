// Same normalization used for host tags: trims, drops empties, de-dupes.
// Validate and normalize monitor tags.
function normalizeTags(rawTags) {
    if (rawTags === undefined || rawTags === null || rawTags === '') return [];

    const list = Array.isArray(rawTags) ? rawTags :
        typeof rawTags === 'string' ? rawTags.split(',') : null;

    if (!list || list.some(tag => typeof tag !== 'string')) {
        throw new Error('tags must be a string or an array of strings');
    }

    const cleaned = [...new Set(list.map(tag => tag.trim()).filter(Boolean))];

    if (cleaned.length > 20 || cleaned.some(tag => tag.length > 50)) {
        throw new Error('tags may contain at most 20 entries, each up to 50 characters');
    }
    return cleaned;
}

function validateName(value) {
    return typeof value === 'string' && value.trim().length > 0 &&
        value.trim().length <= 255
        ? null : 'name must be a non-empty string of at most 255 characters';
}

function validateUrl(value) {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > 500) {
        return 'url must be a non-empty string of at most 500 characters';
    }
    try {
        const parsed = new URL(value.trim());
        if (!['http:', 'https:'].includes(parsed.protocol) ||
            parsed.username || parsed.password) {
            return 'url must use HTTP or HTTPS and cannot contain credentials';
        }
    } catch {
        return 'url must be a valid HTTP or HTTPS URL';
    }
    return null;
}

function validateInterval(value) {
    return Number.isInteger(value) && value >= 30 && value <= 3600;
}

function validateRenotify(value) {
    return Number.isInteger(value) &&
        (value === 0 || (value >= 5 && value <= 1440));
}

const RENOTIFY_ERROR =
    'renotify_minutes must be 0 (disabled) or an integer between 5 and 1440';

function validateFailureThreshold(value) {
    return Number.isInteger(value) && value >= 1 && value <= 10;
}

const FAILURE_THRESHOLD_ERROR =
    'failure_threshold must be an integer between 1 and 10';

function validateHeartbeatGraceSeconds(value) {
    return Number.isInteger(value) && value >= 0 && value <= 86400;
}

const HEARTBEAT_GRACE_ERROR =
    'heartbeat_grace_seconds must be an integer between 0 and 86400';

function validateSloTargetPercent(value) {
    return typeof value === 'number' &&
        Number.isFinite(value) &&
        value >= 90 &&
        value <= 100 &&
        Math.abs(value * 100 - Math.round(value * 100)) < 1e-8;
}

function validateSloWindowDays(value) {
    return Number.isInteger(value) && value >= 1 && value <= 365;
}

const SLO_TARGET_ERROR =
    'slo_target_percent must be a number between 90 and 100 with at most 2 decimal places';

const SLO_WINDOW_ERROR =
    'slo_window_days must be an integer between 1 and 365';

const DNS_EXPECTED_VALUES_ERROR =
    'dns_expected_values must be an array of at most 20 valid, non-empty strings (maximum 1024 characters each)';

function isValidDnsHostname(value) {
    if (typeof value !== 'string' || value.length > 253 || !value.length) {
        return false;
    }

    const hostname = value.replace(/\.$/, '');

    return hostname.length > 0 &&
        hostname.split('.').every(label =>
            label.length <= 63 &&
            /^[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?$/.test(label)
        );
}

function validateDnsExpectedValues(recordType, values) {
    if (
        !Array.isArray(values) ||
        values.length > 20 ||
        values.some(value =>
            typeof value !== 'string' ||
            !value.trim() ||
            value.trim().length > 1024
        )
    ) {
        return false;
    }

    const cleaned = values.map(value => value.trim());

    if (new Set(cleaned).size !== cleaned.length) return false;

    return cleaned.every(value => {
        if (recordType === 'A') return require('node:net').isIP(value) === 4;
        if (recordType === 'AAAA') return require('node:net').isIP(value) === 6;

        if (recordType === 'CNAME' || recordType === 'NS') {
            return isValidDnsHostname(value);
        }

        if (recordType === 'MX') {
            const match = value.match(/^(\d{1,5})\s+(.+)$/);
            return Boolean(
                match &&
                Number(match[1]) <= 65535 &&
                isValidDnsHostname(match[2].trim())
            );
        }

        if (recordType === 'TXT') return true;

        return false;
    });
}

const HTTP_METHODS = new Set([
    'GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'
]);

const HTTP_SETTINGS_ERROR =
    'HTTP request settings are only supported for HTTP monitors';

function validateHttpMethod(value) {
    return typeof value === 'string' &&
        HTTP_METHODS.has(value.trim().toUpperCase());
}

function validateHttpHeaders(value) {
    if (
        value === null ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        Object.getPrototypeOf(value) !== Object.prototype
    ) {
        return false;
    }

    const entries = Object.entries(value);

    if (entries.length > 50) return false;

    const forbiddenHeaders = new Set([
        'host',
        'content-length',
        'connection',
        'transfer-encoding',
        'proxy-authorization',
        'proxy-connection',
        'upgrade'
    ]);

    return entries.every(([key, headerValue]) => {
        return (
            /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key) &&
            key.length <= 100 &&
            !forbiddenHeaders.has(key.toLowerCase()) &&
            typeof headerValue === 'string' &&
            headerValue.length <= 8192 &&
            !/[\r\n]/.test(headerValue)
        );
    });
}

function validateHttpBody(value) {
    return value === null ||
        (
            typeof value === 'string' &&
            Buffer.byteLength(value, 'utf8') <= 1_000_000
        );
}

function validateTimeout(value) {
    return Number.isInteger(value) && value >= 1 && value <= 30000;
}

function validateTcpTimeout(value) {
    return Number.isInteger(value) && value >= 1000 && value <= 30000;
}

function validateExpectedStatusCodes(value) {
    return value === null || (
        Array.isArray(value) &&
        value.length >= 1 &&
        value.length <= 20 &&
        value.every(code =>
            Number.isInteger(code) && code >= 100 && code <= 599
        ) &&
        new Set(value).size === value.length
    );
}

function validateExpectedKeyword(value) {
    return value === null || (
        typeof value === 'string' &&
        value.trim().length >= 1 &&
        value.length <= 500
    );
}

function validateMaxResponseTime(value) {
    return value === null ||
        (Number.isInteger(value) && value >= 1 && value <= 30000);
}

const EXPECTED_STATUS_CODES_ERROR = 'expected_status_codes must be null or an array of 1 to 20 unique integer HTTP status codes between 100 and 599';

const EXPECTED_KEYWORD_ERROR =
    'expected_keyword must be null or a non-empty string of at most 500 characters';

const MAX_RESPONSE_TIME_ERROR =
    'max_response_time_ms must be null or an integer between 1 and 30000';

function validateMonitorId(value) {
    return /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) &&
        Number(value) > 0 && Number(value) <= 2147483647;
}

module.exports = {
    normalizeTags,
    validateName,
    validateUrl,
    validateInterval,
    validateRenotify,
    RENOTIFY_ERROR,
    validateFailureThreshold,
    FAILURE_THRESHOLD_ERROR,
    validateHeartbeatGraceSeconds,
    HEARTBEAT_GRACE_ERROR,
    validateSloTargetPercent,
    validateSloWindowDays,
    SLO_TARGET_ERROR,
    SLO_WINDOW_ERROR,
    DNS_EXPECTED_VALUES_ERROR,
    validateDnsExpectedValues,
    HTTP_SETTINGS_ERROR,
    validateHttpMethod,
    validateHttpHeaders,
    validateHttpBody,
    validateTimeout,
    validateTcpTimeout,
    validateExpectedStatusCodes,
    validateExpectedKeyword,
    validateMaxResponseTime,
    EXPECTED_STATUS_CODES_ERROR,
    EXPECTED_KEYWORD_ERROR,
    MAX_RESPONSE_TIME_ERROR,
    validateMonitorId
};
