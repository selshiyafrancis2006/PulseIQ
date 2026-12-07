// Two rules are identical when every setting that decides when they fire is
// the same: owner, scope (all hosts or one host), metric, operator, the
// warning, critical and recovery thresholds, the duration (samples or
// seconds) and the no-data limit, and for APM rules also service, route,
// window and minimum requests. The enabled flag, the severity label and the
// notification settings do not change when a rule fires, so they are ignored.

class DuplicateRuleError extends Error {
    constructor(existingRuleId) {
        super('An identical alert rule already exists');
        this.name = 'DuplicateRuleError';
        this.code = 'DUPLICATE_RULE';
        this.existingRuleId = existingRuleId;
    }
}

const RULE_LOCK_NAMESPACE = 4711;

const numberOrNull = (value) =>
    value === null || value === undefined ? null : Number(value);

// Serialises rule changes for one user for the rest of the transaction, so two
// simultaneous requests cannot both pass the duplicate check.
async function lockUserRules(client, userId) {
    await client.query(
        'SELECT pg_advisory_xact_lock($1, $2)',
        [RULE_LOCK_NAMESPACE, userId]
    );
}

// `rule` needs metric_name, operator, threshold, duration and host_id. Host
// rules can add critical_threshold, recovery_threshold, duration_seconds and
// no_data_minutes. APM rules can add service_name, route, window_minutes and
// min_requests.
async function findDuplicateRule(client, userId, rule, excludeId = null) {
    const result = await client.query(
        `SELECT id
         FROM alert_rules
         WHERE user_id = $1
           AND metric_name = $2
           AND operator = $3
           AND threshold = $4
           AND host_id IS NOT DISTINCT FROM $5
           AND service_name IS NOT DISTINCT FROM $6
           AND route IS NOT DISTINCT FROM $7
           AND duration IS NOT DISTINCT FROM $8
           AND ($9::int IS NULL OR window_minutes IS NOT DISTINCT FROM $9)
           AND ($10::int IS NULL OR min_requests IS NOT DISTINCT FROM $10)
           AND ($11::int IS NULL OR id <> $11)
           AND critical_threshold IS NOT DISTINCT FROM $12::float8
           AND recovery_threshold IS NOT DISTINCT FROM $13::float8
           AND duration_seconds IS NOT DISTINCT FROM $14::int
           AND no_data_minutes IS NOT DISTINCT FROM $15::int
         ORDER BY id
         LIMIT 1`,
        [
            userId,
            rule.metric_name,
            rule.operator,
            Number(rule.threshold),
            rule.host_id ?? null,
            rule.service_name ?? null,
            rule.route ?? null,
            rule.duration ?? 1,
            rule.window_minutes ?? null,
            rule.min_requests ?? null,
            excludeId,
            numberOrNull(rule.critical_threshold),
            numberOrNull(rule.recovery_threshold),
            numberOrNull(rule.duration_seconds),
            numberOrNull(rule.no_data_minutes)
        ]
    );

    return result.rows[0]?.id ?? null;
}

// True when an edit changes one of those settings. Toggling is_active alone
// must still work on rules that are already duplicated from before this
// check existed.
function identityChanged(existing, merged) {
    return ['metric_name', 'operator', 'host_id', 'service_name', 'route',
        'duration', 'window_minutes', 'min_requests', 'critical_threshold',
        'recovery_threshold', 'duration_seconds', 'no_data_minutes'].some(
        (field) => (existing[field] ?? null) !== (merged[field] ?? null)
    ) || Number(existing.threshold) !== Number(merged.threshold);
}

module.exports = {
    DuplicateRuleError,
    findDuplicateRule,
    identityChanged,
    lockUserRules
};
