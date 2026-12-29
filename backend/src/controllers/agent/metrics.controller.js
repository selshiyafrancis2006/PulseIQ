const { randomUUID } = require('crypto');
const pool = require('../../config/db');
const {
    BUILT_IN_METRICS,
    INGESTED_METRIC_NAMES,
    isPercentageMetric
} = require('../../config/metricRegistry');
const { OPTIONAL_METRICS } = require('../../config/metrics');
const { evaluateAlerts } = require('../../services/alert.service');
const { broadcastMetrics } = require('../../services/websocket.service');
const { validateCustomMetrics } = require('../../services/customMetrics.service');
const { saveCustomMetrics } = require('../../services/customMetricsIngestion.service');
const { cleanString, cleanInt, cleanDate } = require('../../utils/agentInput');

function sanitizeMetadata(raw) {
    if (!raw || typeof raw !== 'object') return null;

    return {
        hostname: cleanString(raw.hostname),
        os: cleanString(raw.os),
        platform: cleanString(raw.platform, 50),
        arch: cleanString(raw.arch, 50),
        cpu_model: cleanString(raw.cpu_model),
        cpu_cores: cleanInt(raw.cpu_cores),
        total_memory_mb: cleanInt(raw.total_memory_mb),
        ip_address: cleanString(raw.ip_address, 64),
        agent_version: cleanString(raw.agent_version, 50),
        boot_time: cleanDate(raw.boot_time)
    };
}

async function saveHostMetadata(hostId, metadata) {
    await pool.query(
        `UPDATE hosts SET
            hostname = COALESCE($1, hostname),
            os = COALESCE($2, os),
            platform = COALESCE($3, platform),
            arch = COALESCE($4, arch),
            cpu_model = COALESCE($5, cpu_model),
            cpu_cores = COALESCE($6, cpu_cores),
            total_memory_mb = COALESCE($7, total_memory_mb),
            ip_address = COALESCE($8, ip_address),
            agent_version = COALESCE($9, agent_version),
            boot_time = COALESCE($10, boot_time)
         WHERE id = $11`,
        [
            metadata.hostname,
            metadata.os,
            metadata.platform,
            metadata.arch,
            metadata.cpu_model,
            metadata.cpu_cores,
            metadata.total_memory_mb,
            metadata.ip_address,
            metadata.agent_version,
            metadata.boot_time,
            hostId
        ]
    );
}

async function receiveMetrics(req, res) {
    try {
        const {
            cpu_usage,
            memory_usage,
            disk_usage,
            network_in,
            network_out,
            sample_id,
            collected_at
        } = req.body;

        const metricValues = Object.fromEntries(
            INGESTED_METRIC_NAMES.map(name => [name, req.body[name]])
        );

        // Optional metrics are accepted only when supplied by the agent.
        for (const key of OPTIONAL_METRICS) {
            const value = req.body[key];

            if (value !== undefined && value !== null) {
                metricValues[key] = value;
            }
        }

        for (const [key, value] of Object.entries(metricValues)) {
            if (OPTIONAL_METRICS.includes(key) && (value === undefined || value === null)) {
                continue;
            }

            if (
                typeof value !== 'number' ||
                !Number.isFinite(value) ||
                value < 0 ||
                (isPercentageMetric(key) && value > 100)
            ) {
                return res.status(400).json({
                    error: `Invalid metric value: ${key}`
                });
            }
        }

        if (
            sample_id !== undefined &&
            (
                typeof sample_id !== 'string' ||
                !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sample_id)
            )
        ) {
            return res.status(400).json({ error: 'Invalid sample_id' });
        }

        let collectedAt = null;

        if (collected_at !== undefined) {
            const timestampParts = typeof collected_at === 'string'
                ? collected_at.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|([+-])(\d{2}):(\d{2}))$/i)
                : null;

            if (!timestampParts) {
                return res.status(400).json({ error: 'Invalid collected_at' });
            }

            const year = Number(timestampParts[1]);
            const month = Number(timestampParts[2]);
            const day = Number(timestampParts[3]);
            const hour = Number(timestampParts[4]);
            const minute = Number(timestampParts[5]);
            const second = Number(timestampParts[6]);
            const offsetHour = Number(timestampParts[9] || 0);
            const offsetMinute = Number(timestampParts[10] || 0);

            const isLeapYear =
                year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);

            const daysInMonth = [
                31, isLeapYear ? 29 : 28, 31, 30, 31, 30,
                31, 31, 30, 31, 30, 31
            ];

            if (
                year < 1 ||
                month < 1 ||
                month > 12 ||
                day < 1 ||
                day > daysInMonth[month - 1] ||
                hour > 23 ||
                minute > 59 ||
                second > 59 ||
                offsetHour > 23 ||
                offsetMinute > 59
            ) {
                return res.status(400).json({ error: 'Invalid collected_at' });
            }

            const parsedDate = new Date(collected_at);

            if (
                Number.isNaN(parsedDate.getTime()) ||
                parsedDate.getTime() > Date.now() + 5 * 60 * 1000
            ) {
                return res.status(400).json({ error: 'Invalid collected_at' });
            }

            collectedAt = parsedDate.toISOString();
        }

        const client = await pool.connect();
        let savedMetric;

        try {
            await client.query('BEGIN');

            const effectiveSampleId = sample_id || randomUUID();
            const effectiveCollectedAt = collectedAt || new Date().toISOString();

            const result = await client.query(
                `INSERT INTO metrics (
                    cpu_usage,
                    memory_usage,
                    disk_usage,
                    network_in,
                    network_out,
                    host_id,
                    sample_id,
                    collected_at,
                    load_avg,
                    swap_usage
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                ON CONFLICT (host_id, sample_id) DO NOTHING
                RETURNING *`,
                [
                    cpu_usage,
                    memory_usage,
                    disk_usage,
                    network_in,
                    network_out,
                    req.agentHost.id,
                    effectiveSampleId,
                    effectiveCollectedAt,
                    metricValues.load_avg ?? null,
                    metricValues.swap_usage ?? null
                ]
            );

            savedMetric = result.rows[0];

            if (!savedMetric) {
                const existing = await client.query(
                    `SELECT *
                     FROM metrics
                     WHERE host_id = $1 AND sample_id = $2`,
                    [req.agentHost.id, effectiveSampleId]
                );

                if (!existing.rows[0]) {
                    throw new Error(
                        'Conflicting metric sample could not be retrieved'
                    );
                }

                savedMetric = existing.rows[0];
                await client.query('COMMIT');
                return res.status(200).json(savedMetric);
            }

            const observations = BUILT_IN_METRICS
                .filter(({ name }) =>
                    metricValues[name] !== undefined &&
                    metricValues[name] !== null
                )
                .map(({ name, unit }) => ({
                    metric_name: name,
                    value: metricValues[name],
                    unit,
                    tags: {}
                }));

            await client.query(
                `INSERT INTO metric_observations (
                    host_id,
                    sample_id,
                    metric_name,
                    value,
                    unit,
                    tags,
                    collected_at
                )
                SELECT
                    $1,
                    $2,
                    observation.metric_name,
                    observation.value,
                    observation.unit,
                    COALESCE(observation.tags, '{}'::jsonb),
                    $4
                FROM jsonb_to_recordset($3::jsonb) AS observation(
                    metric_name TEXT,
                    value DOUBLE PRECISION,
                    unit TEXT,
                    tags JSONB
                )
                ON CONFLICT (host_id, sample_id, metric_name, tags)
                DO NOTHING`,
                [
                    req.agentHost.id,
                    effectiveSampleId,
                    JSON.stringify(observations),
                    effectiveCollectedAt
                ]
            );

            await client.query(
                'UPDATE hosts SET last_seen_at = NOW() WHERE id = $1',
                [req.agentHost.id]
            );

            await client.query('COMMIT');
        } catch (dbErr) {
            await client.query('ROLLBACK');
            throw dbErr;
        } finally {
            client.release();
        }
        // Host metadata is optional and must never break metric ingestion.
        const metadata = sanitizeMetadata(req.body.metadata);
        if (metadata) {
            try {
                await saveHostMetadata(req.agentHost.id, metadata);
            } catch (metaErr) {
                console.error('Failed to save host metadata:', metaErr);
            }
        }

        // Run post-ingestion side effects independently.
        const sideEffects = [
            ['evaluateAlerts', () => evaluateAlerts(savedMetric)],
            ['broadcastMetrics', () => broadcastMetrics(savedMetric)]
        ];

        for (const [label, run] of sideEffects) {
            try {
                await run();
            } catch (sideEffectErr) {
                console.error(
                    `Post-ingestion step failed (${label}, host_id: ${req.agentHost.id}):`,
                    sideEffectErr
                );
            }
        }

        res.status(201).json(savedMetric);
    } catch (err) {
        console.error('Agent metrics ingestion error:', err);
        res.status(500).json({
            error: 'Failed to save metrics'
        });
    }
}

async function receiveCustomMetrics(req, res) {
    try {
        const validation = validateCustomMetrics(req.body);

        if (validation.error) {
            return res.status(400).json({ error: validation.error });
        }

        const sample = validation.value;
        const result = await saveCustomMetrics(req.agentHost.id, sample);

        return res.status(result.inserted > 0 ? 201 : 200).json({
            sample_id: sample.sample_id,
            inserted: result.inserted,
            duplicates: result.duplicates,
            observations: result.observations
        });
    } catch (err) {
        console.error('Agent custom metrics ingestion error:', err);

        return res.status(500).json({
            error: 'Failed to save custom metrics'
        });
    }
}

module.exports = {
    receiveMetrics,
    receiveCustomMetrics
};
