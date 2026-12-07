// The decision logic for one host metric rule, with no database access.
//
// The live alert engine (alert.service.js) and the threshold preview
// (alertRulePreview.service.js) both run samples through step(), so "would
// have fired N times" is computed by exactly the logic that really fires.
//
// A rule has up to three levels on the metric's scale:
//   - threshold           the warning level (the only level on simple rules)
//   - critical_threshold  optional, further out than threshold
//   - recovery_threshold  optional, back inside threshold. Once firing, the
//                         rule only recovers when the value reaches this
//                         level, so a value that hovers around the threshold
//                         does not open and close alerts over and over.
//
// "Further out" means higher for > and >=, lower for < and <=.

// Missing samples must not count as breaching time. With a time-based
// duration, a gap longer than this between two breaching samples restarts
// the clock.
const MAX_GAP_MS = (
    Number(process.env.ALERT_DURATION_MAX_GAP_SECONDS) || 300
) * 1000;

function compare(operator, value, threshold) {
    switch (operator) {
        case '>': return value > threshold;
        case '<': return value < threshold;
        case '>=': return value >= threshold;
        case '<=': return value <= threshold;
        default: return false;
    }
}

const isUpward = (operator) => operator === '>' || operator === '>=';

const hasNumber = (value) =>
    value !== null && value !== undefined && Number.isFinite(Number(value));

// null when the value is fine, otherwise the level it has reached.
function breachLevel(rule, value) {
    const warning = compare(rule.operator, value, Number(rule.threshold));

    if (!hasNumber(rule.critical_threshold)) {
        if (!warning) return null;
        return rule.severity === 'critical' ? 'critical' : 'warning';
    }

    if (compare(rule.operator, value, Number(rule.critical_threshold))) {
        return 'critical';
    }

    return warning ? 'warning' : null;
}

// The level a firing alert of this severity was measured against.
function thresholdFor(rule, severity) {
    return severity === 'critical' && hasNumber(rule.critical_threshold)
        ? Number(rule.critical_threshold)
        : Number(rule.threshold);
}

// True when a firing rule may close. Without a recovery threshold that is as
// soon as the value is no longer breaching.
function hasRecovered(rule, value) {
    if (!hasNumber(rule.recovery_threshold)) return true;

    const recovery = Number(rule.recovery_threshold);

    return isUpward(rule.operator) ? value <= recovery : value >= recovery;
}

function initialState() {
    return {
        is_breaching: false,
        consecutive_breaches: 0,
        breach_started_at: null,
        last_breach_at: null,
        severity: null
    };
}

function sameState(a, b) {
    return a.is_breaching === b.is_breaching
        && a.consecutive_breaches === b.consecutive_breaches
        && a.breach_started_at === b.breach_started_at
        && a.last_breach_at === b.last_breach_at
        && a.severity === b.severity;
}

// Moves one rule one sample forward.
//
//   state  { is_breaching, consecutive_breaches, breach_started_at (ms),
//            last_breach_at (ms), severity of the open alert }
//   value  the sample's value
//   atMs   the sample's own time in ms (collection time, not arrival time)
//
// Returns { state, changed, event }. `event` is one of
//   { type: 'trigger',  severity }  open an alert
//   { type: 'escalate', severity }  an open warning alert reached critical
//   { type: 'recover' }             close the open alert
// or null. With allowOpen = false nothing is opened or escalated; the sample
// can only close an alert.
function step(rule, state, value, atMs, { allowOpen = true } = {}) {
    const level = breachLevel(rule, value);
    let next = { ...state };
    let event = null;

    if (state.is_breaching) {
        if (level === null) {
            if (hasRecovered(rule, value)) {
                next = initialState();
                event = { type: 'recover' };
            }
            // Otherwise the value is between the two levels: keep firing.
        } else if (
            allowOpen &&
            level === 'critical' &&
            state.severity !== 'critical'
        ) {
            next.severity = 'critical';
            event = { type: 'escalate', severity: 'critical' };
        }

        return { state: next, changed: !sameState(state, next), event };
    }

    if (level === null) {
        next = initialState();
        return { state: next, changed: !sameState(state, next), event };
    }

    if (!allowOpen) {
        return { state, changed: false, event: null };
    }

    const timeBased = hasNumber(rule.duration_seconds) &&
        Number(rule.duration_seconds) > 0;

    let count = state.consecutive_breaches + 1;
    let startedAt = state.breach_started_at;

    if (
        timeBased &&
        startedAt !== null &&
        state.last_breach_at !== null &&
        atMs - state.last_breach_at > MAX_GAP_MS
    ) {
        // The agent was silent for too long: start timing again.
        startedAt = null;
        count = 1;
    }

    if (startedAt === null) startedAt = atMs;

    const satisfied = timeBased
        ? atMs - startedAt >= Number(rule.duration_seconds) * 1000
        : count >= Math.max(1, Number(rule.duration) || 1);

    if (satisfied) {
        next = {
            is_breaching: true,
            consecutive_breaches: 0,
            breach_started_at: null,
            last_breach_at: atMs,
            severity: level
        };
        event = { type: 'trigger', severity: level };
    } else {
        next = {
            is_breaching: false,
            consecutive_breaches: count,
            breach_started_at: startedAt,
            last_breach_at: atMs,
            severity: null
        };
    }

    return { state: next, changed: !sameState(state, next), event };
}

// Replays samples [{ at (ms), value }] in time order and lists every alert
// the rule would have raised.
function simulate(rule, samples) {
    let state = initialState();
    const firings = [];
    let open = null;

    for (const sample of samples) {
        const result = step(rule, state, sample.value, sample.at);
        state = result.state;

        if (result.event?.type === 'trigger') {
            open = {
                opened_at: sample.at,
                resolved_at: null,
                severity: result.event.severity,
                peak_value: sample.value
            };
            firings.push(open);
        } else if (result.event?.type === 'escalate' && open) {
            open.severity = 'critical';
        } else if (result.event?.type === 'recover' && open) {
            open.resolved_at = sample.at;
            open = null;
        }

        if (open) {
            const worse = isUpward(rule.operator)
                ? sample.value > open.peak_value
                : sample.value < open.peak_value;

            if (worse) open.peak_value = sample.value;
        }
    }

    return firings;
}

module.exports = {
    MAX_GAP_MS,
    breachLevel,
    compare,
    hasRecovered,
    initialState,
    isUpward,
    simulate,
    step,
    thresholdFor
};
