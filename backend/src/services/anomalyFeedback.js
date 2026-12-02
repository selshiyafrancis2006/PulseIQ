// Anomaly feedback: what a status of `expected` or `not_anomaly` changes.
//
// Both statuses mean "a reading like this should not alert me". For each
// series (host + metric, plus service and route for APM) the largest
// deviation from normal that was given such a status in the last
// ANOMALY_FEEDBACK_LOOKBACK_DAYS days becomes a *tolerance*, kept separately
// for spikes and for drops and widened by ANOMALY_FEEDBACK_TOLERANCE_FACTOR.
// A new reading that would be an anomaly, but deviates no more than the
// tolerance in the same direction, is held back.
// A reading that goes beyond the tolerance is reported again, and if it
// extends an incident that carries feedback, that incident is reopened.
//
// Nothing is stored for this: the tolerance is read from the `anomalies` rows
// themselves, so changing a status back to `open` takes the feedback away,
// and the feedback expires with the rows (ANOMALY_RETENTION_DAYS).

const FEEDBACK_STATUSES = Object.freeze(['expected', 'not_anomaly']);

const toNumberOrNull = (value) => {
    if (value === null || value === undefined) return null;

    const number = Number(value);

    return Number.isFinite(number) ? number : null;
};

// SQL for one LATERAL join that adds spike_tolerance and drop_tolerance to
// host-metric candidates. `daysParam` is the placeholder of the lookback in
// days, for example '$3'. Needs `hostExpr` and `metricExpr` from the caller.
const hostToleranceJoin = (daysParam, hostExpr, metricExpr) => `
        LEFT JOIN LATERAL (
            SELECT
                MAX(ABS(f.value - f.baseline_mean))
                    FILTER (WHERE f.value >= f.baseline_mean) AS spike_tolerance,
                MAX(ABS(f.value - f.baseline_mean))
                    FILTER (WHERE f.value < f.baseline_mean) AS drop_tolerance
            FROM anomalies f
            WHERE f.host_id = ${hostExpr}
              AND f.metric_name = ${metricExpr}
              AND f.route IS NULL
              AND f.status IN ('expected', 'not_anomaly')
              AND f.status_updated_at >=
                    NOW() - (${daysParam}::int * INTERVAL '1 day')
        ) feedback ON TRUE
`;

const scaled = (value, factor) => {
    const number = toNumberOrNull(value);

    return number === null ? null : number * factor;
};

// Tolerance of a candidate row that went through hostToleranceJoin, widened
// by `factor` (ANOMALY_FEEDBACK_TOLERANCE_FACTOR).
const toleranceFromRow = (row, factor = 1) => ({
    spike: scaled(row?.feedback_spike_tolerance, factor),
    drop: scaled(row?.feedback_drop_tolerance, factor)
});

const routeKey = (hostId, metricName, serviceName, route) =>
    `${hostId}|${metricName}|${serviceName || ''}|${route || ''}`;

// Tolerances of every APM route series that has feedback.
// Returns a Map: routeKey -> { spike, drop }.
async function loadRouteTolerances(client, lookbackDays, factor = 1) {
    const result = await client.query(
        `SELECT host_id,
                metric_name,
                COALESCE(service_name, '') AS service_name,
                route,
                MAX(ABS(value - baseline_mean))
                    FILTER (WHERE value >= baseline_mean) AS spike_tolerance,
                MAX(ABS(value - baseline_mean))
                    FILTER (WHERE value < baseline_mean) AS drop_tolerance
         FROM anomalies
         WHERE route IS NOT NULL
           AND status IN ('expected', 'not_anomaly')
           AND status_updated_at >= NOW() - ($1::int * INTERVAL '1 day')
         GROUP BY host_id, metric_name, COALESCE(service_name, ''), route`,
        [lookbackDays]
    );

    return new Map(result.rows.map((row) => [
        routeKey(row.host_id, row.metric_name, row.service_name, row.route),
        {
            spike: scaled(row.spike_tolerance, factor),
            drop: scaled(row.drop_tolerance, factor)
        }
    ]));
}

// True when a reading deviates from `mean` by no more than the tolerance in
// its own direction.
function withinTolerance(tolerance, value, mean) {
    if (!tolerance) return false;

    const delta = value - mean;
    const limit = delta >= 0 ? tolerance.spike : tolerance.drop;

    return Number.isFinite(limit) && Math.abs(delta) <= limit;
}

// SET assignments (for an UPDATE of anomalies) that reopen an incident which
// carries feedback: it goes back to `open` and is sent again, because it has
// gone beyond what the feedback accepted. Any other status is left alone.
// `alias` is the table alias of the row being updated; `extra` narrows the
// condition further.
const reopenAssignments = (alias, extra = '') => {
    const condition =
        `${alias}.status IN ('expected', 'not_anomaly') ${extra}`;

    return `
        status = CASE WHEN ${condition}
                      THEN 'open' ELSE ${alias}.status END,
        status_updated_at = CASE WHEN ${condition}
                                 THEN NOW() ELSE ${alias}.status_updated_at END,
        status_updated_by = CASE WHEN ${condition}
                                 THEN NULL ELSE ${alias}.status_updated_by END,
        notified_at = CASE WHEN ${condition}
                           THEN NULL ELSE ${alias}.notified_at END,
        notification_claimed_at = CASE WHEN ${condition}
                                       THEN NULL
                                       ELSE ${alias}.notification_claimed_at END`;
};

module.exports = {
    FEEDBACK_STATUSES,
    hostToleranceJoin,
    toleranceFromRow,
    routeKey,
    loadRouteTolerances,
    withinTolerance,
    reopenAssignments
};
