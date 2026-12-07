const pool = require('../config/db');
const { getMetric } = require('../config/metricRegistry');
const { isUpward, simulate } = require('./alertRuleEngine');

// A global rule is replayed on this many hosts at most (most recently seen
// first), and a host contributes at most this many raw samples.
const MAX_HOSTS = 25;
const MAX_SAMPLES_PER_HOST = 50000;
// The chart is downsampled to about this many points.
const CHART_POINTS = 240;
const MIN_BUCKET_MS = 60 * 1000;

async function loadHosts(userId, hostId) {
    if (hostId !== null) {
        const result = await pool.query(
            'SELECT id, name FROM hosts WHERE id = $1 AND user_id = $2',
            [hostId, userId]
        );

        return { hosts: result.rows, truncated: false };
    }

    const result = await pool.query(
        `SELECT id, name
         FROM hosts
         WHERE user_id = $1
         ORDER BY last_seen_at DESC NULLS LAST, id
         LIMIT $2`,
        [userId, MAX_HOSTS + 1]
    );

    return {
        hosts: result.rows.slice(0, MAX_HOSTS),
        truncated: result.rows.length > MAX_HOSTS
    };
}

async function loadSamples(hostId, metricName, fromMs, toMs) {
    const result = await pool.query(
        `SELECT collected_at, value
         FROM metric_observations
         WHERE host_id = $1
           AND metric_name = $2
           AND tags = '{}'::jsonb
           AND collected_at >= $3
           AND collected_at <= $4
         ORDER BY collected_at ASC, id ASC
         LIMIT $5`,
        [hostId, metricName, new Date(fromMs), new Date(toMs), MAX_SAMPLES_PER_HOST]
    );

    return result.rows.map(row => ({
        at: new Date(row.collected_at).getTime(),
        value: Number(row.value)
    }));
}

// One point per bucket: the value that comes closest to breaching, so a short
// spike is still visible after downsampling.
function downsample(samples, fromMs, toMs, upward) {
    const bucketMs = Math.max(
        MIN_BUCKET_MS,
        Math.ceil((toMs - fromMs) / CHART_POINTS)
    );
    const buckets = new Map();

    for (const sample of samples) {
        const key = Math.floor((sample.at - fromMs) / bucketMs);
        const current = buckets.get(key);

        if (
            current === undefined ||
            (upward ? sample.value > current.v : sample.value < current.v)
        ) {
            buckets.set(key, { t: fromMs + key * bucketMs, v: sample.value });
        }
    }

    return [...buckets.keys()]
        .sort((a, b) => a - b)
        .map(key => buckets.get(key));
}

const iso = (ms) => (ms === null ? null : new Date(ms).toISOString());

// "Would have fired N times": replays the last `hours` of real samples
// through the rule's own decision logic (alertRuleEngine.step). Nothing is
// saved and nothing is sent. Returns null when the rule's host is not the
// user's.
async function previewRule(userId, { rule, hours, chartHostId }) {
    const { hosts, truncated } = await loadHosts(userId, rule.host_id);

    if (rule.host_id !== null && hosts.length === 0) return null;

    const toMs = Date.now();
    const fromMs = toMs - hours * 60 * 60 * 1000;
    const upward = isUpward(rule.operator);
    const perHost = [];

    for (const host of hosts) {
        const samples = await loadSamples(host.id, rule.metric_name, fromMs, toMs);
        const firings = simulate(rule, samples);

        perHost.push({
            host,
            samples,
            firings,
            summary: {
                host_id: host.id,
                host_name: host.name,
                samples: samples.length,
                fires: firings.length,
                critical_fires: firings.filter(f => f.severity === 'critical').length
            }
        });
    }

    // Chart the host the caller asked for, otherwise the one that fired most.
    const chosen =
        perHost.find(entry => entry.host.id === chartHostId) ||
        [...perHost]
            .filter(entry => entry.samples.length > 0)
            .sort((a, b) =>
                b.firings.length - a.firings.length ||
                b.samples.length - a.samples.length
            )[0] ||
        perHost[0] ||
        null;

    const metric = getMetric(rule.metric_name);

    return {
        metric_name: rule.metric_name,
        unit: metric?.unit ?? '',
        hours,
        from: iso(fromMs),
        to: iso(toMs),
        thresholds: {
            operator: rule.operator,
            warning: Number(rule.threshold),
            critical: rule.critical_threshold ?? null,
            recovery: rule.recovery_threshold ?? null
        },
        total_fires: perHost.reduce((sum, entry) => sum + entry.firings.length, 0),
        critical_fires: perHost.reduce(
            (sum, entry) => sum + entry.summary.critical_fires,
            0
        ),
        samples: perHost.reduce((sum, entry) => sum + entry.samples.length, 0),
        host_count: hosts.length,
        truncated_hosts: truncated,
        hosts: perHost
            .map(entry => entry.summary)
            .sort((a, b) => b.fires - a.fires || a.host_name.localeCompare(b.host_name)),
        chart: chosen
            ? {
                host_id: chosen.host.id,
                host_name: chosen.host.name,
                points: downsample(chosen.samples, fromMs, toMs, upward),
                firings: chosen.firings.map(firing => ({
                    opened_at: iso(firing.opened_at),
                    resolved_at: iso(firing.resolved_at),
                    severity: firing.severity,
                    peak_value: firing.peak_value
                }))
            }
            : null
    };
}

module.exports = { MAX_HOSTS, previewRule };
