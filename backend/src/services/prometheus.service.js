const { Registry, Gauge } = require('@prometheus-io/client');
const pool = require('../config/db');
const { METRIC_NAMES } = require('../config/metrics');
const { getRollupHealth } = require('./metricRollupHealth.service');
const { syncSharedHealth } = require('./sharedJobHealth.service');
const {
    OFFLINE_THRESHOLD_SECONDS,
    statusSql
} = require('../utils/hostStatus');

const LABEL_NAMES = ['host_id', 'host_name'];

const createGauge = (registry, name, help) => {
    return new Gauge({
        name,
        help,
        labelNames: LABEL_NAMES,
        registers: [registry]
    });
};

const setIfValid = (
    gauge,
    labels,
    value,
    { multiplier = 1, min = 0, max = Infinity } = {}
) => {
    if (value === null || value === undefined) {
        return;
    }

    const numericValue = Number(value);

    if (
        !Number.isFinite(numericValue) ||
        numericValue < min ||
        numericValue > max
    ) {
        return;
    }

    gauge.set(labels, numericValue * multiplier);
};

const addGauge = (registry, name, help, value) => {
    new Gauge({ name, help, registers: [registry] }).set(value);
};

// This backend instance. Scrape every instance to see them all.
const addProcessMetrics = (registry) => {
    const memory = process.memoryUsage();
    const cpu = process.cpuUsage();

    addGauge(registry, 'pulseiq_backend_resident_memory_bytes',
        'Resident memory of this backend process.', memory.rss);
    addGauge(registry, 'pulseiq_backend_heap_used_bytes',
        'JavaScript heap in use.', memory.heapUsed);
    addGauge(registry, 'pulseiq_backend_cpu_seconds',
        'CPU time used by this process since it started.',
        (cpu.user + cpu.system) / 1e6);
    addGauge(registry, 'pulseiq_backend_uptime_seconds',
        'Seconds since this process started.', process.uptime());
};

const addDatabaseMetrics = async (registry) => {
    addGauge(registry, 'pulseiq_db_pool_connections',
        'Connections open in this instance\'s pool.', pool.totalCount);
    addGauge(registry, 'pulseiq_db_pool_idle_connections',
        'Idle connections in this instance\'s pool.', pool.idleCount);
    addGauge(registry, 'pulseiq_db_pool_waiting_requests',
        'Queries waiting for a connection.', pool.waitingCount);

    const { rows: [database] } = await pool.query(
        `SELECT pg_database_size(current_database()) AS size,
                (SELECT COUNT(*)::int FROM pg_stat_activity
                 WHERE datname = current_database()) AS connections,
                current_setting('max_connections')::int AS max_connections,
                (SELECT COUNT(*)::int FROM alert_notification_outbox
                 WHERE status = 'pending') AS pending_notifications`
    );

    addGauge(registry, 'pulseiq_db_size_bytes',
        'Size of the PulseIQ database.', Number(database.size));
    addGauge(registry, 'pulseiq_db_connections',
        'Connections to the database from all clients.', database.connections);
    addGauge(registry, 'pulseiq_db_max_connections',
        'PostgreSQL max_connections.', database.max_connections);
    addGauge(registry, 'pulseiq_notifications_pending',
        'Alert notifications not yet delivered.', database.pending_notifications);
};

const getPrometheusMetrics = async () => {
    const registry = new Registry();

    const rollupHealthy = new Gauge({
        name: 'pulseiq_metric_rollup_healthy',
        help: 'Whether a metric rollup job is healthy (1 = healthy, 0 = stale or never succeeded).',
        labelNames: ['job'],
        registers: [registry]
    });

    addProcessMetrics(registry);
    await addDatabaseMetrics(registry);

    await syncSharedHealth();
    const rollupHealth = getRollupHealth();

    for (const [jobName, state] of Object.entries(rollupHealth.jobs)) {
        rollupHealthy.set({ job: jobName }, state.healthy ? 1 : 0);
    }

    const result = await pool.query(
        `SELECT
            h.id,
            h.name,
            h.last_seen_at,
            ${statusSql('h', 1)} AS status,
            latest.cpu_usage,
            latest.memory_usage,
            latest.disk_usage,
            latest.network_in,
            latest.network_out
         FROM hosts h
         LEFT JOIN LATERAL (
            SELECT
                cpu_usage,
                memory_usage,
                disk_usage,
                network_in,
                network_out
            FROM metrics
            WHERE host_id = h.id
            ORDER BY COALESCE(collected_at, timestamp) DESC
            LIMIT 1
         ) latest ON TRUE
         ORDER BY h.id ASC`,
        [OFFLINE_THRESHOLD_SECONDS]
    );

    const hostUp = createGauge(
        registry,
        'pulseiq_host_up',
        'Whether the host has a recent heartbeat (1 = online, 0 = pending or offline).'
    );

    const hostLastSeen = createGauge(
        registry,
        'pulseiq_host_last_seen_timestamp_seconds',
        'Unix timestamp of the host last heartbeat.'
    );

    const cpuUsage = createGauge(
        registry,
        'pulseiq_cpu_usage_percent',
        'Latest host CPU usage percentage.'
    );

    const memoryUsage = createGauge(
        registry,
        'pulseiq_memory_usage_percent',
        'Latest host memory usage percentage.'
    );

    const diskUsage = createGauge(
        registry,
        'pulseiq_disk_usage_percent',
        'Latest host disk usage percentage.'
    );

    const networkReceive = createGauge(
        registry,
        'pulseiq_network_receive_bytes_per_second',
        'Latest host network receive rate in bytes per second.'
    );

    const networkTransmit = createGauge(
        registry,
        'pulseiq_network_transmit_bytes_per_second',
        'Latest host network transmit rate in bytes per second.'
    );
    // Keep one series per known host metric, including quiet metrics.
    const anomaliesLast24h = new Gauge({
        name: 'pulseiq_anomalies_24h',
        help: 'Anomalies recorded in the last 24 hours, by metric.',
        labelNames: ['metric_name'],
        registers: [registry]
    });

    for (const metricName of METRIC_NAMES) {
        anomaliesLast24h.set({ metric_name: metricName }, 0);
    }

    const anomalyCounts = await pool.query(
        `SELECT metric_name, COUNT(*)::int AS count
         FROM anomalies
         WHERE timestamp >= NOW() - INTERVAL '24 hours'
         GROUP BY metric_name`
    );

    for (const row of anomalyCounts.rows) {
        anomaliesLast24h.set(
            { metric_name: row.metric_name },
            Number(row.count)
        );
    }

    // Latest hourly anomaly detection summary, when available.
    const lastDetection =
        rollupHealth.jobs['anomaly-hourly']?.lastResult?.anomalyDetection;

    if (lastDetection) {
        const detectionRun = new Gauge({
            name: 'pulseiq_anomaly_detection_last_run',
            help: 'Counts from the most recent hourly anomaly detection pass.',
            labelNames: ['outcome'],
            registers: [registry]
        });

        detectionRun.set(
            { outcome: 'examined' },
            Number(lastDetection.examined) || 0
        );
        detectionRun.set(
            { outcome: 'detected' },
            Number(lastDetection.detected) || 0
        );
        detectionRun.set(
            { outcome: 'extended' },
            Number(lastDetection.extended) || 0
        );
        detectionRun.set(
            { outcome: 'guarded' },
            Number(lastDetection.guarded) || 0
        );
    }

    for (const host of result.rows) {
        const labels = {
            host_id: String(host.id),
            host_name: host.name
        };

        hostUp.set(labels, host.status === 'online' ? 1 : 0);

        if (host.last_seen_at !== null) {
            const lastSeenSeconds =
                new Date(host.last_seen_at).getTime() / 1000;

            if (Number.isFinite(lastSeenSeconds)) {
                hostLastSeen.set(labels, lastSeenSeconds);
            }
        }

        setIfValid(cpuUsage, labels, host.cpu_usage, { max: 100 });
        setIfValid(memoryUsage, labels, host.memory_usage, { max: 100 });
        setIfValid(diskUsage, labels, host.disk_usage, { max: 100 });

        // The agent stores network rates in KB/s.
        setIfValid(networkReceive, labels, host.network_in, { multiplier: 1024 });
        setIfValid(networkTransmit, labels, host.network_out, { multiplier: 1024 });
    }

    return {
        contentType: registry.contentType,
        body: await registry.metrics()
    };
};

module.exports = { getPrometheusMetrics };
