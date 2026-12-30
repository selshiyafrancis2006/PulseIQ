const {
    fetchRules,
    createRule,
    updateRule,
    deleteRule,
    RULE_SEVERITIES
} = require('../services/alert.service');

const {
    decodeCursor,
    fetchAlerts,
    fetchAlertHistory,
    fetchAlertHistoryVersion,
    fetchAlertFilterOptions,
    fetchAlertEvents,
    acknowledgeAlert,
    acknowledgeAlerts,
    unacknowledgeAlerts,
    fetchAlertHistoryExport
} = require('../services/alertHistory.service');

const { fetchAlertDetails } = require('../services/alertDetails.service');
const { alertsToCsv } = require('../utils/alertCsv');

const { previewRule } = require('../services/alertRulePreview.service');

// Shared with the frontend, so a filter it offers is always accepted here.
const HISTORY_FILTERS = require('../../../shared/alertHistoryFilters.json');
const { METRIC_NAMES, isPercentageMetric } = require('../config/metricRegistry');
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

const getAlerts = async (req, res) => {
    try {
        const { host_id, limit: rawLimit, offset: rawOffset } = req.query;

        if (
            host_id !== undefined &&
            (
                !/^[1-9]\d*$/.test(String(host_id)) ||
                !Number.isSafeInteger(Number(host_id)) || Number(host_id) > 2147483647
            )
        ) {
            return res.status(400).json({ error: 'A valid host_id is required' });
        }

        const limit = rawLimit === undefined ? 20 : Number(rawLimit);
        const offset = rawOffset === undefined ? 0 : Number(rawOffset);

        if (
            !Number.isInteger(limit) ||
            limit < 1 ||
            limit > 100 ||
            !Number.isSafeInteger(offset) ||
            offset < 0
        ) {
            return res.status(400).json({
                error: 'limit must be an integer from 1 to 100 and offset must be a non-negative integer'
            });
        }

        const alerts = await fetchAlerts(
            host_id === undefined ? null : Number(host_id),
            req.user.id,
            limit,
            offset
        );

        res.json(alerts);
    } catch (err) {
        console.error('Failed to fetch alerts:', err);
        res.status(500).json({ error: 'Failed to fetch alerts' });
    }
};

// Validates the filters shared by the history list and the export. Returns
// { error } or { filters }.
function parseHistoryFilters(query) {
    const singleValueKeys = [
        'host_id', 'metric', 'status', 'severity', 'limit',
        'cursor', 'offset', 'range', 'from', 'to', 'sort',
        'kind', 'rule', 'acknowledgement', 'search'
    ];

    for (const key of singleValueKeys) {
        if (Array.isArray(query[key])) {
            return { error: `${key} must be provided once` };
        }
    }

    if (query.host_id !== undefined &&
        (!/^[1-9]\d*$/.test(String(query.host_id)) ||
         !Number.isSafeInteger(Number(query.host_id)) || Number(query.host_id) > 2147483647)) {
        return { error: 'A valid host_id is required' };
    }

    if (query.metric !== undefined &&
        (typeof query.metric !== 'string' || query.metric.trim() === '')) {
        return { error: 'A valid metric is required' };
    }

    if (query.status !== undefined &&
        !HISTORY_FILTERS.status.includes(query.status)) {
        return { error: 'status must be active or resolved' };
    }

    if (query.severity !== undefined &&
        !HISTORY_FILTERS.severity.includes(query.severity)) {
        return { error: 'severity must be warning, critical or info' };
    }
    if (query.kind !== undefined && !HISTORY_FILTERS.kind.includes(query.kind)) {
        return { error: 'Invalid alert kind' };
    }

    if (query.acknowledgement !== undefined &&
        !HISTORY_FILTERS.acknowledgement.includes(query.acknowledgement)) {
        return { error: 'Invalid acknowledgement filter' };
    }

    let rule = null;

    if (query.rule !== undefined) {
        const match = /^(alert|process):([1-9]\d*)$/.exec(query.rule);

        if (!match || !Number.isSafeInteger(Number(match[2])) || Number(match[2]) > 2147483647) {
            return { error: 'Invalid rule filter' };
        }

        rule = query.rule;
    }

    let search = null;

    if (query.search !== undefined) {
        if (typeof query.search !== 'string') {
            return { error: 'search must be text' };
        }

        const text = query.search.trim();

        if (text.length > 100) {
            return { error: 'search must be at most 100 characters' };
        }

        search = text || null;
    }

    const range = query.range ?? 'all';
    const sort = query.sort ?? 'newest';

    if (!HISTORY_FILTERS.range.includes(range)) {
        return { error: 'Invalid time range' };
    }

    if (!HISTORY_FILTERS.sort.includes(sort)) {
        return { error: 'Invalid sort order' };
    }

    let from = null;
    let to = null;

    if (range === 'custom') {
        const hasTimezone = value =>
            typeof value === 'string' &&
            /(Z|[+-]\d{2}:\d{2})$/i.test(value);

        if (!hasTimezone(query.from) || !hasTimezone(query.to) ||
            !Number.isFinite(Date.parse(query.from)) ||
            !Number.isFinite(Date.parse(query.to)) ||
            Date.parse(query.from) >= Date.parse(query.to)) {
            return { error: 'Custom range requires valid from and to timestamps, with from before to' };
        }

        from = query.from;
        to = query.to;
    } else if (query.from !== undefined || query.to !== undefined) {
        return { error: 'from and to are only supported with range=custom' };
    }

    return {
        filters: {
            hostId: query.host_id === undefined ? null : Number(query.host_id),
            metric: query.metric ?? null,
            status: query.status ?? null,
            severity: query.severity ?? null,
            kind: query.kind ?? null,
            rule,
            acknowledgement: query.acknowledgement ?? null,
            search,
            range,
            from,
            to,
            sort
        }
    };
}

const getAlertHistory = async (req, res) => {
    try {
        const query = req.query;
        const { error, filters } = parseHistoryFilters(query);

        if (error) return res.status(400).json({ error });

        const limit = query.limit === undefined ? 20 : Number(query.limit);

        if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
            return res.status(400).json({ error: 'limit must be from 1 to 100' });
        }

        if (query.offset !== undefined) {
            return res.status(400).json({
                error: 'offset is not supported; pass the next_cursor of the previous page as cursor'
            });
        }

        const cursor = query.cursor === undefined
            ? null
            : decodeCursor(query.cursor);

        if (query.cursor !== undefined &&
            (!cursor || cursor.sort !== filters.sort)) {
            return res.status(400).json({ error: 'A valid cursor is required' });
        }

        const result = await fetchAlertHistory(req.user.id, {
            ...filters,
            limit,
            cursor
        });

        return res.json(result);
    } catch (err) {
        if (req.query.cursor !== undefined &&
            ['22007', '22008', 'INVALID_CURSOR'].includes(err.code)) {
            return res.status(400).json({ error: 'A valid cursor is required' });
        }

        console.error('Failed to fetch alert history:', err);
        return res.status(500).json({ error: 'Failed to fetch alert history' });
    }
};
const getAlertHistoryFilters = async (req, res) => {
    try {
        return res.json(await fetchAlertFilterOptions(req.user.id));
    } catch (err) {
        console.error('Failed to fetch alert history filters:', err);
        return res.status(500).json({ error: 'Failed to fetch alert history filters' });
    }
};

const getRules = async (req, res) => {
    try {
        const rules = await fetchRules(req.user.id);
        res.json(rules);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to fetch alert rules' });
    }
};

const postRule = async (req, res) => {
    try {
        const validationError = validateRuleFields(req.body, { creating: true });

        if (validationError) {
            return res.status(400).json({ error: validationError });
        }

        if (
            (req.body.channel_ids?.length ?? 0) > 0 &&
            req.body.notification_routing !== 'SELECTED'
        ) {
            return res.status(400).json({
                error: 'channel_ids can only be used with notification_routing SELECTED'
            });
        }

        const rule = {
            metric_name: req.body.metric_name,
            operator: req.body.operator,
            threshold: req.body.threshold,
            duration: req.body.duration ?? 1,
            is_active: req.body.is_active ?? true,
            host_id: req.body.host_id ?? null,
            severity: req.body.severity ?? 'warning',
            critical_threshold: req.body.critical_threshold ?? null,
            recovery_threshold: req.body.recovery_threshold ?? null,
            duration_seconds: req.body.duration_seconds ?? null,
            notification_routing: req.body.notification_routing ?? 'ALL',
            channel_ids: req.body.channel_ids ?? [],
            renotify_minutes: req.body.renotify_minutes ?? null,
            no_data_minutes: req.body.no_data_minutes ?? null
        };

        const created = await createRule(req.user.id, rule);

        if (!created) {
            return res.status(404).json({
                error: 'Host not found or not owned by this user'
            });
        }

        return res.status(201).json(created);
    } catch (err) {
        if (err.code === 'DUPLICATE_RULE') {
            return res.status(409).json({
                error: err.message,
                existing_rule_id: err.existingRuleId
            });
        }

        if (err.code === 'INVALID_RULE') {
            return res.status(400).json({ error: err.message });
        }

        if (err.code === 'RULE_LIMIT') {
            return res.status(409).json({ error: err.message });
        }

        console.error('Failed to create alert rule:', err);
        return res.status(500).json({ error: 'Failed to create alert rule' });
    }
};

const putRule = async (req, res) => {
    try {
        if (!validRuleId(req.params.id)) {
            return res.status(400).json({ error: 'A valid alert rule id is required' });
        }

        const validationError = validateRuleFields(req.body);

        if (validationError) {
            return res.status(400).json({ error: validationError });
        }

        // Adding a critical threshold turns the rule into a warning rule
        // with a critical level, unless the request says otherwise.
        if (
            typeof req.body.critical_threshold === 'number' &&
            !has(req.body, 'severity')
        ) {
            req.body = { ...req.body, severity: 'warning' };
        }

        if (Object.keys(req.body).length === 0) {
            return res.status(400).json({ error: 'At least one rule field is required' });
        }

        const existingRules = await fetchRules(req.user.id);
        const existingRule = existingRules.find(
            rule => Number(rule.id) === Number(req.params.id)
        );

        if (!existingRule) {
            return res.status(404).json({
                error: 'Alert rule not found or host not owned by this user'
            });
        }

        const mergedRule = Object.fromEntries(
            [...RULE_FIELDS]
                .map(field => [
                    field,
                    Object.prototype.hasOwnProperty.call(req.body, field)
                        ? req.body[field]
                        : existingRule[field]
                ])
                .filter(([, value]) => value !== undefined)
        );

        mergedRule.threshold = Number(mergedRule.threshold);

        const mergedValidationError = validateRuleFields(mergedRule);

        if (mergedValidationError) {
            return res.status(400).json({ error: mergedValidationError });
        }

        const updated = await updateRule(
            Number(req.params.id),
            req.user.id,
            req.body
        );

        if (!updated) {
            return res.status(404).json({
                error: 'Alert rule not found or host not owned by this user'
            });
        }

        return res.json(updated);
    } catch (err) {
        if (err.code === 'DUPLICATE_RULE') {
            return res.status(409).json({
                error: err.message,
                existing_rule_id: err.existingRuleId
            });
        }

        if (err.code === 'INVALID_RULE') {
            return res.status(400).json({ error: err.message });
        }

        console.error('Failed to update alert rule:', err);
        return res.status(500).json({ error: 'Failed to update alert rule' });
    }
};

const deleteRuleController = async (req, res) => {
    try {
        if (!validRuleId(req.params.id)) {
            return res.status(400).json({ error: 'A valid alert rule id is required' });
        }

        const deleted = await deleteRule(Number(req.params.id), req.user.id);

        if (!deleted) {
            return res.status(404).json({ error: 'Alert rule not found' });
        }

        return res.json({
            message: 'Alert rule deleted',
            id: deleted.id
        });
    } catch (err) {
        console.error('Failed to delete alert rule:', err);
        return res.status(500).json({ error: 'Failed to delete alert rule' });
    }
};

// Replays the last hours of samples through a rule that is not saved yet.
const postRulePreview = async (req, res) => {
    try {
        const body = req.body;

        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return res.status(400).json({ error: 'A valid rule object is required' });
        }

        const { hours, chart_host_id: chartHostId, ...ruleBody } = body;

        // A preview has no use for routing, so those fields are not accepted.
        const previewFields = [
            'metric_name', 'operator', 'threshold', 'duration', 'host_id',
            'severity', 'critical_threshold', 'recovery_threshold',
            'duration_seconds'
        ];

        if (Object.keys(ruleBody).some(key => !previewFields.includes(key))) {
            return res.status(400).json({ error: 'Unsupported alert rule field' });
        }

        const validationError = validateRuleFields(ruleBody, { creating: true });

        if (validationError) {
            return res.status(400).json({ error: validationError });
        }

        if (
            hours !== undefined &&
            (!Number.isInteger(hours) || hours < 1 || hours > 72)
        ) {
            return res.status(400).json({
                error: 'hours must be a whole number from 1 to 72'
            });
        }

        if (
            chartHostId !== undefined &&
            chartHostId !== null &&
            (!Number.isSafeInteger(chartHostId) || chartHostId < 1 || chartHostId > 2147483647)
        ) {
            return res.status(400).json({
                error: 'chart_host_id must be a positive integer'
            });
        }

        const result = await previewRule(req.user.id, {
            rule: {
                metric_name: ruleBody.metric_name,
                operator: ruleBody.operator,
                threshold: ruleBody.threshold,
                duration: ruleBody.duration ?? 1,
                host_id: ruleBody.host_id ?? null,
                severity: ruleBody.severity ?? 'warning',
                critical_threshold: ruleBody.critical_threshold ?? null,
                recovery_threshold: ruleBody.recovery_threshold ?? null,
                duration_seconds: ruleBody.duration_seconds ?? null
            },
            hours: hours ?? 24,
            chartHostId: chartHostId ?? null
        });

        if (!result) {
            return res.status(404).json({
                error: 'Host not found or not owned by this user'
            });
        }

        return res.json(result);
    } catch (err) {
        console.error('Failed to preview alert rule:', err);
        return res.status(500).json({ error: 'Failed to preview alert rule' });
    }
};

const ALERT_IDS_ERROR = 'Provide 1 to 20 unique valid alert IDs';

const validAlertIds = (ids) =>
    Array.isArray(ids) &&
    ids.length >= 1 &&
    ids.length <= 20 &&
    ids.every(id => Number.isSafeInteger(id) && id >= 1 && id <= 2147483647) &&
    new Set(ids).size === ids.length;

// The optional note of an acknowledgement.
function parseNote(body) {
    const raw = body?.note;

    if (raw === undefined || raw === null) return { note: null };

    if (typeof raw !== 'string' || raw.trim().length > 500) {
        return { error: 'note must be text of at most 500 characters' };
    }

    return { note: raw.trim() || null };
}

const postAcknowledgeAlert = async (req, res) => {
    try {
        const { id } = req.params;

        if (!/^[1-9]\d*$/.test(String(id)) || !Number.isSafeInteger(Number(id)) || Number(id) > 2147483647) {
            return res.status(400).json({ error: 'A valid alert id is required' });
        }

        const { error, note } = parseNote(req.body);

        if (error) return res.status(400).json({ error });

        const alert = await acknowledgeAlert(Number(id), req.user.id, req.actor.id, note);

        if (!alert) {
            return res.status(404).json({ error: 'Alert not found' });
        }

        res.json({
            message: 'Alert acknowledged',
            ...alert
        });
    } catch (err) {
        if (err.code === 'ALERT_RESOLVED') {
            return res.status(409).json({
                error: 'A resolved alert cannot be acknowledged'
            });
        }

        console.error('Failed to acknowledge alert:', err);
        res.status(500).json({ error: 'Failed to acknowledge alert' });
    }
};
const postBulkAcknowledgeAlerts = async (req, res) => {
    try {
        const ids = req.body?.ids;

        if (!validAlertIds(ids)) {
            return res.status(400).json({ error: ALERT_IDS_ERROR });
        }

        const { error, note } = parseNote(req.body);

        if (error) return res.status(400).json({ error });

        const acknowledged = await acknowledgeAlerts(ids, req.user.id, req.actor.id, note);

        return res.json({
            message: 'Bulk acknowledgement completed',
            requestedCount: ids.length,
            acknowledgedCount: acknowledged.length,
            skippedCount: ids.length - acknowledged.length,
            alerts: acknowledged
        });
    } catch (err) {
        console.error('Failed to bulk acknowledge alerts:', err);
        return res.status(500).json({
            error: 'Failed to acknowledge alerts'
        });
    }
};
const getAlertHistoryVersion = async (req, res) => {
    try {
        return res.json({ version: await fetchAlertHistoryVersion(req.user.id) });
    } catch (err) {
        console.error('Failed to fetch alert history version:', err);
        return res.status(500).json({ error: 'Failed to fetch alert history version' });
    }
};

const getAlertEvents = async (req, res) => {
    try {
        const { id } = req.params;

        if (!/^[1-9]\d*$/.test(String(id)) || Number(id) > 2147483647) {
            return res.status(400).json({ error: 'A valid alert id is required' });
        }

        const events = await fetchAlertEvents(Number(id), req.user.id);

        if (!events) {
            return res.status(404).json({ error: 'Alert not found' });
        }

        return res.json({ events });
    } catch (err) {
        console.error('Failed to fetch alert events:', err);
        return res.status(500).json({ error: 'Failed to fetch alert events' });
    }
};

const postUndoAcknowledgeAlerts = async (req, res) => {
    try {
        const ids = req.body?.ids;

        if (!validAlertIds(ids)) {
            return res.status(400).json({ error: ALERT_IDS_ERROR });
        }

        return res.json({ ids: await unacknowledgeAlerts(ids, req.user.id, req.actor.id) });
    } catch (err) {
        console.error('Failed to undo acknowledgement:', err);
        return res.status(500).json({ error: 'Failed to undo acknowledgement' });
    }
};

const getAlertHistoryExport = async (req, res) => {
    try {
        const { error, filters } = parseHistoryFilters(req.query);

        if (error) return res.status(400).json({ error });

        const { alerts, truncated } =
            await fetchAlertHistoryExport(req.user.id, filters);

        res.set('Content-Type', 'text/csv; charset=utf-8');
        res.set('Content-Disposition', 'attachment; filename="alert-history.csv"');
        res.set('X-Export-Truncated', String(truncated));
        return res.send(alertsToCsv(alerts));
    } catch (err) {
        console.error('Failed to export alert history:', err);
        return res.status(500).json({ error: 'Failed to export alert history' });
    }
};

const getAlertDetails = async (req, res) => {
    try {
        const { id } = req.params;

        if (!/^[1-9]\d*$/.test(String(id)) || Number(id) > 2147483647) {
            return res.status(400).json({ error: 'A valid alert id is required' });
        }

        const details = await fetchAlertDetails(Number(id), req.user.id);

        if (!details) {
            return res.status(404).json({ error: 'Alert not found' });
        }

        return res.json(details);
    } catch (err) {
        console.error('Failed to fetch alert details:', err);
        return res.status(500).json({ error: 'Failed to fetch alert details' });
    }
};

module.exports = { getAlertHistoryExport, getAlertDetails, postUndoAcknowledgeAlerts, getAlertHistory, getAlertHistoryVersion, getAlertEvents, getAlertHistoryFilters, getAlerts, getRules, postRule, postRulePreview, putRule, deleteRuleController, postAcknowledgeAlert, postBulkAcknowledgeAlerts };
