const { RULE_SEVERITIES } = require('../../services/alert.service');
const { METRIC_NAMES, isPercentageMetric } = require('../../config/metricRegistry');
const VALID_METRICS = new Set(METRIC_NAMES);

const VALID_OPERATORS = new Set(['>', '<', '>=', '<=']);


const RULE_FIELDS = new Set([
    'metric_name',
    'operator',
    'threshold',
    'duration',
    'is_active',
    'host_id',
    'severity',
    'critical_threshold',
    'recovery_threshold',
    'duration_seconds',
    'notification_routing',
    'channel_ids',
    'renotify_minutes',
    'no_data_minutes'
]);

const has = (object, key) =>
    Object.prototype.hasOwnProperty.call(object, key);

const isUpward = (operator) => operator === '>' || operator === '>=';

// Checks a level (critical or recovery threshold): a finite number that is
// non-negative, at most 100 on percentage metrics, or null to switch it off.
function validateLevel(body, field, label) {
    if (!has(body, field) || body[field] === null) return null;

    const value = body[field];

    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return `${field} must be a finite number or null`;
    }

    if (value < 0) {
        return `${field} must be non-negative`;
    }

    if (
        body.metric_name &&
        isPercentageMetric(body.metric_name) &&
        value > 100
    ) {
        return `${label} must not exceed 100 on a percentage metric`;
    }

    return null;
}

// Fields that depend on each other. Runs on a create body and on an edited
// rule after its changes are merged, so it only checks what is present.
function validateLevelOrder(rule) {
    const hasOperator = typeof rule.operator === 'string';
    const hasThreshold =
        typeof rule.threshold === 'number' && Number.isFinite(rule.threshold);
    const critical = rule.critical_threshold;
    const recovery = rule.recovery_threshold;

    if (hasOperator && hasThreshold) {
        const upward = isUpward(rule.operator);

        if (
            typeof critical === 'number' &&
            (upward ? critical <= rule.threshold : critical >= rule.threshold)
        ) {
            return upward
                ? 'critical_threshold must be higher than the warning threshold'
                : 'critical_threshold must be lower than the warning threshold';
        }

        if (
            typeof recovery === 'number' &&
            (upward ? recovery >= rule.threshold : recovery <= rule.threshold)
        ) {
            return upward
                ? 'recovery_threshold must be lower than the warning threshold'
                : 'recovery_threshold must be higher than the warning threshold';
        }
    }

    if (typeof critical === 'number' && rule.severity === 'critical') {
        return 'A rule with a critical_threshold must have severity warning';
    }

    if (
        rule.notification_routing === 'SELECTED' &&
        Array.isArray(rule.channel_ids) &&
        rule.channel_ids.length === 0
    ) {
        return 'Select at least one notification channel';
    }

    if (
        rule.notification_routing === 'ALL' &&
        Array.isArray(rule.channel_ids) &&
        rule.channel_ids.length > 0
    ) {
        return 'channel_ids can only be used with notification_routing SELECTED';
    }

    return null;
}

function validateRuleFields(body, { creating = false } = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return 'A valid rule object is required';
    }

    const keys = Object.keys(body);

    if (keys.some(key => !RULE_FIELDS.has(key))) {
        return 'Unsupported alert rule field';
    }

    if (creating && ['metric_name', 'operator', 'threshold'].some(
        key => !Object.prototype.hasOwnProperty.call(body, key)
    )) {
        return 'metric_name, operator, and threshold are required';
    }

    if (
        Object.prototype.hasOwnProperty.call(body, 'metric_name') &&
        !VALID_METRICS.has(body.metric_name)
    ) {
        return 'Unsupported metric_name';
    }

    if (
        Object.prototype.hasOwnProperty.call(body, 'operator') &&
        !VALID_OPERATORS.has(body.operator)
    ) {
        return 'Unsupported operator';
    }

    if (Object.prototype.hasOwnProperty.call(body, 'threshold')) {
        const threshold = body.threshold;

        if (typeof threshold !== 'number' || !Number.isFinite(threshold)) {
            return 'threshold must be a finite number';
        }

        const metricName = body.metric_name;

        if (threshold < 0) {
            return 'threshold must be non-negative';
        }

        if (
            metricName &&
            isPercentageMetric(metricName) &&
            threshold > 100
        ) {
            return 'Percentage metric thresholds must not exceed 100';
        }
    }

    if (Object.prototype.hasOwnProperty.call(body, 'duration')) {
        if (
            !Number.isInteger(body.duration) ||
            body.duration < 1 ||
            body.duration > 3600
        ) {
            return 'duration must be an integer from 1 to 3600';
        }
    }

    if (
        Object.prototype.hasOwnProperty.call(body, 'is_active') &&
        typeof body.is_active !== 'boolean'
    ) {
        return 'is_active must be a boolean';
    }

    if (
        Object.prototype.hasOwnProperty.call(body, 'severity') &&
        !RULE_SEVERITIES.includes(body.severity)
    ) {
        return 'severity must be warning or critical';
    }

    const criticalError = validateLevel(
        body,
        'critical_threshold',
        'critical_threshold'
    );

    if (criticalError) return criticalError;

    const recoveryError = validateLevel(
        body,
        'recovery_threshold',
        'recovery_threshold'
    );

    if (recoveryError) return recoveryError;

    if (has(body, 'duration_seconds') && body.duration_seconds !== null) {
        if (
            !Number.isInteger(body.duration_seconds) ||
            body.duration_seconds < 1 ||
            body.duration_seconds > 86400
        ) {
            return 'duration_seconds must be an integer from 1 to 86400';
        }
    }

    if (has(body, 'renotify_minutes') && body.renotify_minutes !== null) {
        if (
            !Number.isInteger(body.renotify_minutes) ||
            body.renotify_minutes < 5 ||
            body.renotify_minutes > 10080
        ) {
            return 'renotify_minutes must be an integer from 5 to 10080';
        }
    }

    if (has(body, 'no_data_minutes') && body.no_data_minutes !== null) {
        if (
            !Number.isInteger(body.no_data_minutes) ||
            body.no_data_minutes < 1 ||
            body.no_data_minutes > 1440
        ) {
            return 'no_data_minutes must be an integer from 1 to 1440';
        }
    }

    if (
        has(body, 'notification_routing') &&
        !['ALL', 'SELECTED'].includes(body.notification_routing)
    ) {
        return 'notification_routing must be ALL or SELECTED';
    }

    if (has(body, 'channel_ids')) {
        const ids = body.channel_ids;

        if (
            !Array.isArray(ids) ||
            ids.length > 50 ||
            ids.some(id => !Number.isSafeInteger(id) || id < 1 || id > 2147483647) ||
            new Set(ids).size !== ids.length
        ) {
            return 'channel_ids must be a list of up to 50 distinct positive integers';
        }
    }

    const orderError = validateLevelOrder(body);

    if (orderError) return orderError;

    if (Object.prototype.hasOwnProperty.call(body, 'host_id')) {
        const hostId = body.host_id;

        if (
            hostId !== null &&
            (
                !Number.isSafeInteger(hostId) ||
                hostId < 1 || hostId > 2147483647
            )
        ) {
            return 'host_id must be a positive integer or null';
        }
    }

    return null;
}

function validRuleId(id) {
    return /^[1-9]\d*$/.test(String(id)) &&
        Number.isSafeInteger(Number(id)) && Number(id) <= 2147483647;
}

module.exports = {
    has,
    validateRuleFields,
    validRuleId,
    RULE_FIELDS,
};
