// "More than N matching logs in M minutes". A rule notifies when it starts
// firing and again when it recovers, through the alert notification outbox.
const db = require('../config/db');
const { parseLogQuery, LogQueryError } = require('../utils/logQuery');
const { countLogs } = require('./logs.service');
const { isUserMuted } = require('./metricAlertNotification.service');
const {
    enqueueAlertNotification,
    processAlertNotificationOutbox
} = require('./alertNotificationOutbox.service');
const { buildLogAlertEvent } = require('./logAlertEvents');

const MAX_RULES = 20;
const FILTERS = ['level', 'service', 'source', 'host', 'search'];

const filtersFor = (rule, now) => parseLogQuery({
    ...rule.filters,
    from: new Date(now - rule.window_minutes * 60 * 1000).toISOString(),
    to: new Date(now).toISOString()
}, now);

const wholeNumber = (value, min, max) =>
    Number.isInteger(value) && value >= min && value <= max;

// Returns the values to store, or throws LogQueryError.
function validateRule(body = {}) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const { threshold, window_minutes: windowMinutes, filters = {} } = body;

    if (!name || name.length > 100 || name.includes('\0')) {
        throw new LogQueryError('name must be 1 to 100 characters');
    }

    if (!wholeNumber(threshold, 0, 1000000)) {
        throw new LogQueryError('threshold must be a whole number from 0 to 1000000');
    }

    if (!wholeNumber(windowMinutes, 1, 60)) {
        throw new LogQueryError('window_minutes must be a whole number from 1 to 60');
    }

    if (!filters || typeof filters !== 'object' || Array.isArray(filters) ||
        Object.keys(filters).some(key => !FILTERS.includes(key))) {
        throw new LogQueryError(`filters may only contain ${FILTERS.join(', ')}`);
    }

    const kept = Object.fromEntries(
        Object.entries(filters).filter(([, value]) => value)
    );
    const rule = { name, threshold, window_minutes: windowMinutes, filters: kept };

    filtersFor(rule, Date.now());

    return rule;
}

async function listRules(userId) {
    const { rows } = await db.query(
        'SELECT * FROM log_alert_rules WHERE user_id = $1 ORDER BY id',
        [userId]
    );

    return rows;
}

async function createRule(userId, body) {
    const rule = validateRule(body);
    const { rows } = await db.query(
        `INSERT INTO log_alert_rules (user_id, name, filters, threshold, window_minutes)
         SELECT $1::int, $2::varchar, $3::jsonb, $4::int, $5::int
         WHERE (SELECT COUNT(*) FROM log_alert_rules WHERE user_id = $1::int) < $6
         RETURNING *`,
        [userId, rule.name, JSON.stringify(rule.filters), rule.threshold,
            rule.window_minutes, MAX_RULES]
    );

    if (!rows[0]) throw new LogQueryError(`You can have at most ${MAX_RULES} log alerts`);

    return rows[0];
}

async function deleteRule(userId, id) {
    const result = await db.query(
        'DELETE FROM log_alert_rules WHERE id = $1 AND user_id = $2',
        [id, userId]
    );

    return result.rowCount > 0;
}

// Returns true when a notification was queued.
async function evaluateRule(ruleId, now) {
    const client = await db.connect();

    try {
        await client.query('BEGIN');

        const { rows: [rule] } = await client.query(
            'SELECT * FROM log_alert_rules WHERE id = $1 FOR UPDATE SKIP LOCKED',
            [ruleId]
        );

        if (!rule) {
            await client.query('COMMIT');
            return false;
        }

        const filters = filtersFor(rule, now);
        const count = await countLogs(rule.user_id, filters);
        const breaching = count > rule.threshold;
        const muted = await isUserMuted(rule.user_id, client, filters.host);
        let { notified } = rule;
        let type = null;
        let suppressedReason = null;

        if (breaching && !notified) {
            // While muted it is recorded once, and sent when the window ends.
            if (!muted) {
                type = 'LOG_ALERT';
                notified = true;
            } else if (!rule.firing) {
                type = 'LOG_ALERT';
                suppressedReason = 'muted by a maintenance window';
            }
        } else if (!breaching && rule.firing) {
            if (notified) {
                type = 'LOG_RECOVERED';
                if (muted) suppressedReason = 'muted by a maintenance window';
            }
            notified = false;
        }

        if (type) {
            await enqueueAlertNotification(client, {
                userId: rule.user_id,
                groupKey: `log-alert:${rule.id}`,
                event: buildLogAlertEvent(type, rule, count),
                suppressedReason
            });
        }

        await client.query(
            `UPDATE log_alert_rules
             SET firing = $2, notified = $3, last_count = $4, last_evaluated_at = NOW()
             WHERE id = $1`,
            [rule.id, breaching, notified, count]
        );
        await client.query('COMMIT');

        return Boolean(type) && suppressedReason === null;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

async function evaluateLogAlerts(now = Date.now()) {
    const { rows } = await db.query('SELECT id FROM log_alert_rules ORDER BY id');
    let queued = 0;

    for (const { id } of rows) {
        try {
            if (await evaluateRule(id, now)) queued += 1;
        } catch (error) {
            console.error(`Log alert ${id} failed:`, error.message);
        }
    }

    if (queued) await processAlertNotificationOutbox();

    return { queued };
}

module.exports = { listRules, createRule, deleteRule, evaluateLogAlerts };
