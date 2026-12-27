const db = require('../../config/db');
const {
    enqueueAlertNotification,
    processAlertNotificationOutbox
} = require('../alertNotificationOutbox.service');
const { isUserMuted } = require('../metricAlertNotification.service');
const { APM_METRICS, BASELINE_WINDOWS, METRIC_LABELS, METRIC_UNITS, compare, getApmSeverity, hasServiceColumn } = require('./config');

// Requests, 5xx count and p95 for one host over the window ending at `endAt`.
async function fetchWindowStats(
    hostId,
    { service, route, minutes, endAt, offsetMinutes = 0 },
    client = db
) {
    const params = [hostId, endAt, minutes, offsetMinutes];
    let filters = '';

    if (route) {
        params.push(route);
        filters += ` AND route = $${params.length}`;
    }

    if (service) {
        params.push(service);
        filters += ` AND service_name = $${params.length}`;
    }

    const result = await client.query(
        `SELECT
            COUNT(*)::int AS requests,
            COUNT(*) FILTER (WHERE status_code >= 500)::int AS errors,
            percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95
         FROM traces
         WHERE host_id = $1
           AND timestamp >  $2::timestamptz
                             - (($3::int + $4::int) * INTERVAL '1 minute')
           AND timestamp <= $2::timestamptz
                             - ($4::int * INTERVAL '1 minute')
           ${filters}`,
        params
    );

    const row = result.rows[0];

    return {
        requests: row.requests,
        errors: row.errors,
        p95: row.p95 === null ? null : Number(row.p95)
    };
}

// Returns { evaluable, value, requests } for one rule on one host.
// evaluable = false means there is not enough traffic to judge, so the
// caller must leave the alert state alone.
async function measureRule(rule, hostId, endAt, includeService, client = db) {
    const scope = {
        route: rule.route || null,
        service: includeService ? rule.service_name || null : null,
        minutes: rule.window_minutes,
        endAt
    };

    const current = await fetchWindowStats(hostId, scope, client);

    if (rule.metric_name === 'apm_throughput_drop') {
        const earlier = await fetchWindowStats(
            hostId,
            {
                ...scope,
                minutes: rule.window_minutes * BASELINE_WINDOWS,
                offsetMinutes: rule.window_minutes
            },
            client
        );

        const baselinePerWindow = earlier.requests / BASELINE_WINDOWS;

        if (baselinePerWindow < rule.min_requests) {
            return {
                evaluable: false,
                requests: current.requests
            };
        }

        const drop = Math.max(
            0,
            ((baselinePerWindow - current.requests) / baselinePerWindow) * 100
        );

        return {
            evaluable: true,
            value: Math.round(drop * 10) / 10,
            requests: current.requests,
            baselineRequests: Math.round(baselinePerWindow)
        };
    }

    if (current.requests < rule.min_requests) {
        return { evaluable: false, requests: current.requests };
    }

    if (rule.metric_name === 'apm_p95_ms') {
        return {
            evaluable: true,
            value: Math.round(current.p95 * 10) / 10,
            requests: current.requests
        };
    }

    return {
        evaluable: true,
        value: Math.round((current.errors / current.requests) * 1000) / 10,
        requests: current.requests
    };
}

function buildApmEvent(type, rule, host, measurement, severity) {
    const label = METRIC_LABELS[rule.metric_name];
    const unit = METRIC_UNITS[rule.metric_name];
    const scopeText = [
        host.name,
        rule.service_name ? `service ${rule.service_name}` : null,
        rule.route ? `route ${rule.route}` : null
    ].filter(Boolean).join(' / ');

    const message = type === 'APM_ALERT'
        ? `${label} is ${measurement.value}${unit} ` +
          `(rule: ${rule.operator} ${rule.threshold}${unit} ` +
          `over ${rule.window_minutes}m) on ${scopeText}`
        : `${label} is back to normal (${measurement.value}${unit}) ` +
          `on ${scopeText}`;

    return {
        type,
        message,
        severity,
        occurredAt: new Date().toISOString(),
        apm: {
            metric: rule.metric_name,
            label,
            unit,
            value: measurement.value,
            threshold: rule.threshold,
            operator: rule.operator,
            windowMinutes: rule.window_minutes,
            requests: measurement.requests,
            hostId: host.id,
            hostName: host.name,
            service: rule.service_name || null,
            route: rule.route || null
        }
    };
}

// One rule on one host. Runs in its own transaction so a failure on one
// pair cannot block the rest.
async function evaluatePair(rule, host, endAt, includeService) {
    const client = await db.connect();
    let notification = null;
    let notificationAlertId = null;
    let outcome = 'unchanged';
    let committed = false;

    try {
        await client.query('BEGIN');

        // The rule may have been disabled or deleted since the list was read.
        // Holding this lock also makes such a change wait, so it sees (and
        // resolves) any alert opened here.
        const live = await client.query(
            `SELECT id FROM alert_rules
             WHERE id = $1 AND is_active = true
             FOR SHARE`,
            [rule.id]
        );

        if (live.rows.length === 0) {
            await client.query('COMMIT');
            return { outcome: 'unchanged' };
        }

        await client.query(
            `INSERT INTO alert_rule_states
                (host_id, rule_id, consecutive_breaches, is_breaching, updated_at)
             VALUES ($1, $2, 0, false, NOW())
             ON CONFLICT (host_id, rule_id) DO NOTHING`,
            [host.id, rule.id]
        );

        const stateResult = await client.query(
            `SELECT consecutive_breaches, is_breaching, open_alert_id
             FROM alert_rule_states
             WHERE host_id = $1 AND rule_id = $2
             FOR UPDATE`,
            [host.id, rule.id]
        );

        const state = stateResult.rows[0];
        const measurement = await measureRule(
            rule,
            host.id,
            endAt,
            includeService,
            client
        );

        if (!measurement.evaluable) {
            await client.query('COMMIT');
            return { outcome: 'insufficient_data' };
        }

        const breaching = compare(
            measurement.value,
            rule.operator,
            Number(rule.threshold)
        );
        const muted = await isUserMuted(rule.user_id, client, host.id);

        if (breaching) {
            if (state.is_breaching) {
                await client.query(
                    `UPDATE alert_rule_states
                     SET last_value = $3, updated_at = NOW()
                     WHERE host_id = $1 AND rule_id = $2`,
                    [host.id, rule.id, measurement.value]
                );
            } else if (muted) {
                // Do not build up breaches while muted.
                outcome = 'muted';
            } else {
                const count = state.consecutive_breaches + 1;

                if (count >= Math.max(1, rule.duration || 1)) {
                    const severity = rule.severity === 'critical'
                        ? 'Critical'
                        : getApmSeverity(
                            rule.metric_name,
                            rule.operator,
                            Number(rule.threshold),
                            measurement.value
                        );

                    const alertResult = await client.query(
                        `INSERT INTO alerts
                            (metric_name, metric_value, average_value, severity,
                             host_id, rule_id, service_name, route, timestamp)
                         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
                         RETURNING id`,
                        [
                            rule.metric_name,
                            measurement.value,
                            rule.threshold,
                            severity,
                            host.id,
                            rule.id,
                            rule.service_name || null,
                            rule.route || null
                        ]
                    );

                    await client.query(
                        `UPDATE alert_rule_states
                         SET consecutive_breaches = 0,
                             is_breaching = true,
                             open_alert_id = $3,
                             last_value = $4,
                             last_notified_at = NOW(),
                             updated_at = NOW()
                         WHERE host_id = $1 AND rule_id = $2`,
                        [host.id, rule.id, alertResult.rows[0].id, measurement.value]
                    );

                    notificationAlertId = alertResult.rows[0].id;
                    notification = buildApmEvent(
                        'APM_ALERT',
                        rule,
                        host,
                        measurement,
                        severity
                    );
                    outcome = 'fired';
                } else {
                    await client.query(
                        `UPDATE alert_rule_states
                         SET consecutive_breaches = $3, updated_at = NOW()
                         WHERE host_id = $1 AND rule_id = $2`,
                        [host.id, rule.id, count]
                    );
                    outcome = 'pending';
                }
            }
        } else if (state.is_breaching) {
            if (state.open_alert_id) {
                await client.query(
                    `UPDATE alerts
                     SET resolved_at = COALESCE(resolved_at, NOW())
                     WHERE id = $1`,
                    [state.open_alert_id]
                );
            }

            await client.query(
                `UPDATE alert_rule_states
                 SET consecutive_breaches = 0,
                     is_breaching = false,
                     open_alert_id = NULL,
                     last_value = $3,
                     last_notified_at = NOW(),
                     updated_at = NOW()
                 WHERE host_id = $1 AND rule_id = $2`,
                [host.id, rule.id, measurement.value]
            );

            // A recovery that happens during maintenance is recorded but
            // not announced.
            if (!muted) {
                notificationAlertId = state.open_alert_id;
                notification = buildApmEvent(
                    'APM_RECOVERED',
                    rule,
                    host,
                    measurement,
                    'Info'
                );
            }

            outcome = muted ? 'recovered_muted' : 'recovered';
        } else if (state.consecutive_breaches !== 0) {
            await client.query(
                `UPDATE alert_rule_states
                 SET consecutive_breaches = 0, updated_at = NOW()
                 WHERE host_id = $1 AND rule_id = $2`,
                [host.id, rule.id]
            );
        }

        if (notification) {
            await enqueueAlertNotification(client, {
                userId: rule.user_id,
                groupKey: `apm:${host.id}:rule:${rule.id}`,
                event: notification,
                alertId: notificationAlertId
            });
        }

        await client.query('COMMIT');
        committed = true;
    } catch (error) {
        try {
            await client.query('ROLLBACK');
        } catch (rollbackError) {
            console.error('APM alert rollback failed:', rollbackError.message);
        }

        throw error;
    } finally {
        client.release();
    }

    if (committed) {
        const delivery = processAlertNotificationOutbox();

        if (process.env.NODE_ENV === 'test') {
            await delivery;
        } else {
            void delivery;
        }
    }

    return { outcome };
}

// Evaluates every active APM rule. `now` can be injected for tests.
async function evaluateApmRules(now = new Date()) {
    const includeService = await hasServiceColumn();
    const summary = {
        evaluated: 0,
        fired: 0,
        recovered: 0,
        muted: 0,
        insufficientData: 0,
        errors: 0
    };

    const pairs = await db.query(
        `SELECT
            ar.id, ar.user_id, ar.metric_name, ar.operator, ar.threshold,
            ar.duration, ar.service_name, ar.route, ar.window_minutes,
            ar.min_requests, ar.severity,
            h.id AS host_id, h.name AS host_name
         FROM alert_rules ar
         JOIN hosts h
           ON h.user_id = ar.user_id
          AND (ar.host_id IS NULL OR h.id = ar.host_id)
         WHERE ar.is_active = true
           AND ar.metric_name = ANY($1::text[])
         ORDER BY ar.id, h.id`,
        [APM_METRICS]
    );

    for (const row of pairs.rows) {
        if (row.service_name && !includeService) {
            // The rule needs traces.service_name, which does not exist yet.
            continue;
        }

        try {
            const result = await evaluatePair(
                row,
                { id: row.host_id, name: row.host_name },
                now,
                includeService
            );

            summary.evaluated += 1;

            if (result.outcome === 'fired') summary.fired += 1;
            if (result.outcome.startsWith('recovered')) summary.recovered += 1;
            if (result.outcome === 'muted') summary.muted += 1;
            if (result.outcome === 'insufficient_data') {
                summary.insufficientData += 1;
            }
        } catch (error) {
            summary.errors += 1;
            console.error(
                `APM rule evaluation failed (rule ${row.id}, host ${row.host_id}):`,
                error.message
            );
        }
    }

    return summary;
}

module.exports = {
    evaluateApmRules
};
