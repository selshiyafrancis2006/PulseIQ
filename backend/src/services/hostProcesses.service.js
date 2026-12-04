const pool = require('../config/db');

// Latest process snapshot of each host, sent by the agent. It is a picture of
// "right now", not a time series, so one row per host is replaced each time.

const MAX_PROCESSES = 50;
const MAX_WATCHED_NAMES = 100;
const MAX_WATCHED_PROCESSES = 500;
const MAX_GROUPS = 50;
const MAX_GROUP_MEMBERS = 5;
const MAX_USER_LENGTH = 64;
const MAX_COMMAND_LENGTH = 300;
const MAX_CPU_CORES = 4096;
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
const MAX_TOTAL_COUNT = 10000000;
const MIN_INTERVAL_MS = 1000;
const MAX_INTERVAL_MS = 60 * 60 * 1000;

// Process states as reported by the host's operating system. The backend
// never derives a state from CPU use. Keep in sync with the agent's
// process-snapshot.js.
const PROCESS_STATES = [
    'running',
    'sleeping',
    'idle',
    'blocked',
    'stopped',
    'zombie',
    'other',
    'unknown'
];

function toNonNegativeNumber(value, max) {
    const number = Number(value);

    if (value === null || value === '' || !Number.isFinite(number) || number < 0) {
        return null;
    }

    return Math.min(number, max);
}

// A missing state (older agents) is "unknown"; a value outside the list is
// "other", so a hostile agent cannot store arbitrary labels.
function normalizeState(value) {
    if (typeof value !== 'string') return 'unknown';

    const state = value.trim().toLowerCase();

    if (!state) return 'unknown';

    return PROCESS_STATES.includes(state) ? state : 'other';
}

function toCount(value, max) {
    if (value === null || value === undefined || value === '') return null;

    const number = Number(value);

    if (!Number.isFinite(number) || number < 0) return null;

    return Math.min(Math.round(number), max);
}

// Control characters are removed: PostgreSQL rejects \u0000 inside jsonb.
function cleanText(value, max) {
    if (typeof value !== 'string') return '';

    return value.replace(/[\u0000-\u001F\u007F]+/g, ' ').trim().slice(0, max);
}

function toWholeNumber(value, min) {
    return Number.isSafeInteger(value) && value >= min && value <= 2147483647
        ? value
        : null;
}

// The detail fields are optional: a key is stored only when its value is valid,
// so snapshots from older agents look exactly as before.
function sanitizeDetails(entry) {
    const details = {};
    const ppid = toWholeNumber(entry.ppid, 0);
    const threads = toWholeNumber(entry.threads, 1);
    const user = cleanText(entry.user, MAX_USER_LENGTH);
    const command = cleanText(entry.command, MAX_COMMAND_LENGTH);
    const startedAt = typeof entry.started_at === 'string'
        ? new Date(entry.started_at)
        : null;

    if (ppid !== null) details.ppid = ppid;
    if (user) details.user = user;
    if (startedAt && !Number.isNaN(startedAt.getTime())) {
        details.started_at = startedAt.toISOString();
    }
    if (threads !== null) details.threads = threads;
    if (command) details.command = command;

    return details;
}

// Keeps only well-formed entries and trims every field, so a buggy or
// hostile agent cannot store arbitrary data. Returns at most 50 entries.
function sanitizeProcesses(raw, limit = MAX_PROCESSES) {
    if (!Array.isArray(raw)) return [];

    const seen = new Set();
    const processes = [];

    for (const entry of raw) {
        if (processes.length >= limit) break;
        if (!entry || typeof entry !== 'object') continue;

        const pid = Number(entry.pid);
        const name = cleanText(entry.name, 255);
        const cpu = toNonNegativeNumber(entry.cpu, 10000);
        const memoryMb = toNonNegativeNumber(entry.memory_mb, 100000000);

        if (!Number.isSafeInteger(pid) || pid < 0 || !name) continue;
        if (cpu === null || memoryMb === null) continue;
        if (seen.has(pid)) continue;

        seen.add(pid);
        processes.push({
            pid,
            name,
            cpu: Number(cpu.toFixed(2)),
            memory_mb: Math.round(memoryMb),
            state: normalizeState(entry.state),
            ...sanitizeDetails(entry)
        });
    }

    return processes;
}

// The processes an agent reports for watched-process rules. `names` are the
// watched names it checked completely; an older agent sends neither.
function sanitizeWatched(body) {
    const rawNames = Array.isArray(body?.watched_names) ? body.watched_names : [];
    const raw = Array.isArray(body?.watched_processes) ? body.watched_processes : [];
    const processes = sanitizeProcesses(raw, MAX_WATCHED_PROCESSES);

    // If any entry was rejected or cut off, absence proves nothing.
    const complete = Array.isArray(body?.watched_processes) &&
        processes.length === raw.length;

    return {
        names: complete
            ? rawNames
                .slice(0, MAX_WATCHED_NAMES)
                .map((name) => cleanText(name, 255).toLowerCase())
                .filter(Boolean)
            : [],
        processes
    };
}

function sanitizeProcessEvents(raw) {
    if (!Array.isArray(raw)) return [];

    const seen = new Set();
    const events = [];

    for (const entry of raw) {
        if (events.length >= 10000) break;
        if (!entry || typeof entry !== 'object') continue;

        const eventId = cleanText(entry.event_id, 36).toLowerCase();
        const eventType = entry.event_type;
        const pid = Number(entry.pid);
        const name = cleanText(entry.name, 255);
        const occurredAt = typeof entry.occurred_at === 'string'
            ? new Date(entry.occurred_at)
            : null;
        const startedAt = typeof entry.started_at === 'string'
            ? new Date(entry.started_at)
            : null;

        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(eventId)) continue;
        if (seen.has(eventId)) continue;
        if (!['PROCESS_STARTED', 'PROCESS_EXITED'].includes(eventType)) continue;
        if (!Number.isSafeInteger(pid) || pid < 0 || !name) continue;
        if (!occurredAt || Number.isNaN(occurredAt.getTime())) continue;
        if (entry.started_at != null && (!startedAt || Number.isNaN(startedAt.getTime()))) continue;

        seen.add(eventId);
        events.push({
            event_id: eventId,
            event_type: eventType,
            pid,
            name,
            started_at: startedAt ? startedAt.toISOString() : null,
            occurred_at: occurredAt.toISOString()
        });
    }

    return events;
}
// Per-name totals computed by the agent over every process of the host.
// Returns null when the agent sent none (an older agent).
function sanitizeGroups(raw) {
    if (!Array.isArray(raw)) return null;

    const seen = new Set();
    const groups = [];

    for (const group of raw) {
        if (groups.length >= MAX_GROUPS) break;
        if (!group || typeof group !== 'object') continue;

        const name = cleanText(group.name, 255);
        const count = toWholeNumber(group.count, 1);
        const cpu = toNonNegativeNumber(group.cpu, 10000);
        const memoryMb = toNonNegativeNumber(group.memory_mb, 100000000);

        if (!name || seen.has(name)) continue;
        if (count === null || cpu === null || memoryMb === null) continue;

        const members = sanitizeProcesses(group.processes).slice(0, MAX_GROUP_MEMBERS);

        seen.add(name);
        groups.push({
            name,
            count: Math.max(count, members.length),
            cpu: Number(cpu.toFixed(2)),
            memory_mb: Math.round(memoryMb),
            processes: members
        });
    }

    return groups;
}

// The agent reports at most a few dozen processes, but also how many the host
// really has (`total_count`), how many are in each state (`state_counts`) and
// how often it reports (`interval_ms`). Each is optional so older agents keep
// working; a missing or invalid value is stored as null.
function sanitizeSnapshotMeta(body, processes) {
    const source = body && typeof body === 'object' ? body : {};
    const listed = Array.isArray(processes) ? processes.length : 0;

    let totalCount = toCount(source.total_count, MAX_TOTAL_COUNT);

    // The host cannot have fewer processes than were listed.
    if (totalCount !== null && totalCount < listed) totalCount = listed;

    let stateCounts = null;

    if (
        totalCount !== null &&
        source.state_counts &&
        typeof source.state_counts === 'object' &&
        !Array.isArray(source.state_counts)
    ) {
        const counts = {};

        for (const state of PROCESS_STATES) {
            const count = toCount(source.state_counts[state], totalCount);

            if (count) counts[state] = count;
        }

        stateCounts = counts;
    }

    let intervalMs = toCount(source.interval_ms, MAX_INTERVAL_MS);

    if (intervalMs !== null && intervalMs < MIN_INTERVAL_MS) intervalMs = null;

    const cores = toWholeNumber(source.cpu_cores, 1);
    const cpuCores = cores !== null && cores <= MAX_CPU_CORES ? cores : null;

    return {
        totalCount,
        stateCounts,
        intervalMs,
        cpuCores,
        groups: sanitizeGroups(source.groups)
    };
}

// A missing, invalid or far-future time falls back to "now", so a wrong agent
// clock can never pin a snapshot in the future and block newer ones.
function resolveCollectedAt(value, now = Date.now()) {
    const time = new Date(value).getTime();

    if (!value || Number.isNaN(time) || time > now + MAX_FUTURE_SKEW_MS) {
        return new Date(now);
    }

    return new Date(time);
}

// An older snapshot (a late retry) never overwrites a newer one.
// The latest snapshot and its raw history samples are committed together.
async function saveHostProcesses(hostId, collectedAt, processes, meta = {}, events = []) {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const result = await client.query(
            `INSERT INTO host_processes
                (host_id, collected_at, processes, total_count, state_counts, interval_ms,
                 cpu_cores, groups, updated_at)
             VALUES ($1, $2, $3::jsonb, $4, $5::jsonb, $6, $7, $8::jsonb, NOW())
             ON CONFLICT (host_id) DO UPDATE
                SET collected_at = EXCLUDED.collected_at,
                    processes = EXCLUDED.processes,
                    total_count = EXCLUDED.total_count,
                    state_counts = EXCLUDED.state_counts,
                    interval_ms = EXCLUDED.interval_ms,
                    cpu_cores = EXCLUDED.cpu_cores,
                    groups = EXCLUDED.groups,
                    updated_at = NOW()
                WHERE host_processes.collected_at <= EXCLUDED.collected_at
             RETURNING host_id`,
            [
                hostId,
                collectedAt,
                JSON.stringify(processes),
                meta.totalCount ?? null,
                meta.stateCounts ? JSON.stringify(meta.stateCounts) : null,
                meta.intervalMs ?? null,
                meta.cpuCores ?? null,
                meta.groups ? JSON.stringify(meta.groups) : null
            ]
        );

        // A late retry is acknowledged but must not add historical samples.
        if (result.rowCount === 0) {
            await client.query('COMMIT');
            return false;
        }

        if (processes.length > 0) {
            await client.query(
                `INSERT INTO host_process_samples
                    (host_id, collected_at, pid, name, cpu, memory_mb, started_at)
                 SELECT
                    $1,
                    $2,
                    sample.pid,
                    sample.name,
                    sample.cpu,
                    sample.memory_mb,
                    sample.started_at
                 FROM jsonb_to_recordset($3::jsonb) AS sample(
                    pid BIGINT,
                    name VARCHAR(255),
                    cpu DOUBLE PRECISION,
                    memory_mb INTEGER,
                    started_at TIMESTAMPTZ
                 )
                 ON CONFLICT (host_id, collected_at, pid)
                 DO UPDATE SET
                    name = EXCLUDED.name,
                    cpu = EXCLUDED.cpu,
                    memory_mb = EXCLUDED.memory_mb,
                    started_at = EXCLUDED.started_at`,
                [hostId, collectedAt, JSON.stringify(processes)]
            );
        }

        if (Array.isArray(events) && events.length > 0) {
            await client.query(
                `INSERT INTO host_process_events
                    (host_id, event_id, event_type, pid, name, started_at, occurred_at)
                 SELECT
                    $1,
                    event.event_id,
                    event.event_type,
                    event.pid,
                    event.name,
                    event.started_at,
                    event.occurred_at
                 FROM jsonb_to_recordset($2::jsonb) AS event(
                    event_id UUID,
                    event_type VARCHAR(32),
                    pid BIGINT,
                    name VARCHAR(255),
                    started_at TIMESTAMPTZ,
                    occurred_at TIMESTAMPTZ
                 )
                 ON CONFLICT (host_id, event_id) DO NOTHING`,
                [hostId, JSON.stringify(events)]
            );
        }
        await client.query('COMMIT');
        return true;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}
// Stored field names to the ones the API returns.
function toApiProcess(process) {
    const { memory_mb: memory, state, ...rest } = process;

    return { ...rest, memory, status: normalizeState(state) };
}

// Returns null when the host does not exist or belongs to another user.
async function getHostProcesses(hostId, userId) {
    const result = await pool.query(
        `SELECT h.id, hp.collected_at, hp.processes,
                hp.total_count, hp.state_counts, hp.interval_ms,
                hp.cpu_cores, hp.groups
         FROM hosts h
         LEFT JOIN host_processes hp ON hp.host_id = h.id
         WHERE h.id = $1 AND h.user_id = $2`,
        [hostId, userId]
    );

    if (result.rows.length === 0) return null;

    const row = result.rows[0];
    const stored = Array.isArray(row.processes) ? row.processes : [];

    return {
        host_id: row.id,
        collected_at: row.collected_at,
        interval_ms: row.interval_ms ?? null,
        // null when the agent is too old to report them
        total_count: row.total_count ?? null,
        state_counts: row.state_counts ?? null,
        cpu_cores: row.cpu_cores ?? null,
        processes: stored.map(toApiProcess),
        groups: Array.isArray(row.groups)
            ? row.groups.map(({ memory_mb: memory, processes, ...group }) => ({
                ...group,
                memory,
                processes: processes.map(toApiProcess)
            }))
            : null
    };
}


// Each range is averaged into buckets (0 = every sample), so one process stays
// far below the point limit however often the agent reports.
const HISTORY_RANGES = {
    '1h': { seconds: 3600, bucket: 0 },
    '6h': { seconds: 21600, bucket: 60 },
    '24h': { seconds: 86400, bucket: 300 },
    '7d': { seconds: 604800, bucket: 300 }
};
const MAX_HISTORY_POINTS = 10000;

// A PID is reused after a process exits, so `startedAt` selects one process.
// The 2 second margin covers start-time drift in stored data.
async function getHostProcessHistory(hostId, userId, range = '1h', pid = null, startedAt = null) {
    const settings = HISTORY_RANGES[range];

    if (!settings) {
        throw new Error('Invalid process history range');
    }

    const host = await pool.query(
        'SELECT id FROM hosts WHERE id = $1 AND user_id = $2',
        [hostId, userId]
    );

    if (host.rows.length === 0) return null;

    const weekly = range === '7d';
    const rawFrom = weekly
        ? "date_trunc('hour', NOW() - INTERVAL '24 hours', 'UTC')"
        : `NOW() - INTERVAL '${settings.seconds} seconds'`;
    const sameProcess = `
        AND ($2::BIGINT IS NULL OR pid = $2)
        AND ($3::TIMESTAMPTZ IS NULL OR started_at BETWEEN
            $3::TIMESTAMPTZ - INTERVAL '2 seconds'
            AND $3::TIMESTAMPTZ + INTERVAL '2 seconds')`;
    // Without a start time, different processes of one PID stay separate rows.
    const instance = 'CASE WHEN $3::TIMESTAMPTZ IS NULL THEN started_at END';
    const bucket = settings.bucket
        ? `to_timestamp(floor(extract(epoch FROM collected_at) / ${settings.bucket}) * ${settings.bucket})`
        : 'collected_at';

    const rollups = weekly
        ? `UNION ALL
            SELECT
                bucket_start AS timestamp,
                pid,
                MIN(started_at) AS started_at,
                MAX(name) AS name,
                SUM(avg_cpu * sample_count) / SUM(sample_count) AS cpu,
                SUM(avg_memory_mb * sample_count) / SUM(sample_count) AS memory,
                MAX(max_cpu) AS max_cpu,
                MAX(max_memory_mb)::DOUBLE PRECISION AS max_memory,
                SUM(sample_count)::INTEGER AS sample_count,
                'hourly'::TEXT AS source
            FROM host_process_rollups_1h
            WHERE host_id = $1
              AND bucket_start >= NOW() - INTERVAL '7 days'
              AND bucket_start < ${rawFrom}
              ${sameProcess}
            GROUP BY bucket_start, pid, ${instance}`
        : '';

    // The newest points are kept if there are too many (all processes at once).
    const result = await pool.query(
        `WITH history AS (
            SELECT
                ${bucket} AS timestamp,
                pid,
                MIN(started_at) AS started_at,
                MAX(name) AS name,
                AVG(cpu)::DOUBLE PRECISION AS cpu,
                AVG(memory_mb)::DOUBLE PRECISION AS memory,
                MAX(cpu)::DOUBLE PRECISION AS max_cpu,
                MAX(memory_mb)::DOUBLE PRECISION AS max_memory,
                COUNT(*)::INTEGER AS sample_count,
                'raw'::TEXT AS source
            FROM host_process_samples
            WHERE host_id = $1
              AND collected_at >= ${rawFrom}
              AND collected_at <= NOW()
              ${sameProcess}
            GROUP BY 1, pid, ${instance}
            ${rollups}
        )
        SELECT *
        FROM (
            SELECT * FROM history
            ORDER BY timestamp DESC, source DESC, pid DESC
            LIMIT ${MAX_HISTORY_POINTS + 1}
        ) newest
        ORDER BY timestamp ASC, source ASC, pid ASC`,
        [hostId, pid, startedAt]
    );

    const truncated = result.rows.length > MAX_HISTORY_POINTS;

    return {
        host_id: hostId,
        range,
        pid,
        started_at: startedAt,
        bucket_seconds: settings.bucket,
        truncated,
        samples: truncated ? result.rows.slice(1) : result.rows
    };
}

async function getHostProcessEvents(hostId, userId, range = '24h', limit = 100) {
    const ranges = {
        '1h': 3600,
        '6h': 21600,
        '24h': 86400,
        '7d': 604800
    };

    const seconds = ranges[range];
    if (!seconds) throw new Error('Invalid process event range');

    const host = await pool.query(
        'SELECT id FROM hosts WHERE id = $1 AND user_id = $2',
        [hostId, userId]
    );

    if (host.rows.length === 0) return null;

    const result = await pool.query(
        `SELECT event_id, event_type, pid, name, started_at, occurred_at
         FROM host_process_events
         WHERE host_id = $1
           AND occurred_at >= NOW() - ($2 * INTERVAL '1 second')
           AND occurred_at <= NOW()
         ORDER BY occurred_at DESC, id DESC
         LIMIT $3`,
        [hostId, seconds, limit]
    );

    return { host_id: hostId, range, events: result.rows };
}
// Each sparkline covers its whole range with at most 30 averaged points, so a
// 6 hour trend really spans 6 hours however often the agent reports.
const SPARKLINE_RANGES = {
    '1h': { seconds: 3600, bucket: 120 },
    '6h': { seconds: 21600, bucket: 720 },
    '24h': { seconds: 86400, bucket: 2880 }
};

async function getHostProcessSparklines(hostId, userId, range = '1h') {
    const settings = SPARKLINE_RANGES[range];

    if (!settings) {
        throw new Error('Invalid process sparkline range');
    }

    const host = await pool.query(
        'SELECT id FROM hosts WHERE id = $1 AND user_id = $2',
        [hostId, userId]
    );

    if (host.rows.length === 0) return null;

    const result = await pool.query(
        // Only the process that holds each PID now, not earlier users of it.
        `WITH recent AS (
            SELECT
                pid,
                collected_at,
                cpu,
                memory_mb,
                name,
                started_at,
                FIRST_VALUE(name) OVER latest AS current_name,
                FIRST_VALUE(started_at) OVER latest AS current_start
            FROM host_process_samples
            WHERE host_id = $1
              AND collected_at >= NOW() - ($2::INTEGER * INTERVAL '1 second')
              AND collected_at <= NOW()
            WINDOW latest AS (PARTITION BY pid ORDER BY collected_at DESC)
        ),
        matching AS (
            SELECT *
            FROM recent
            WHERE CASE
                WHEN current_start IS NULL
                    THEN started_at IS NULL AND name = current_name
                ELSE started_at BETWEEN
                    current_start - INTERVAL '2 seconds'
                    AND current_start + INTERVAL '2 seconds'
            END
        ),
        bucketed AS (
            SELECT
                pid,
                current_name,
                current_start,
                to_timestamp(
                    floor(extract(epoch FROM collected_at) / $3::INTEGER) * $3::INTEGER
                ) AS bucket_start,
                AVG(cpu)::DOUBLE PRECISION AS cpu,
                AVG(memory_mb)::DOUBLE PRECISION AS memory_mb
            FROM matching
            GROUP BY pid, current_name, current_start, bucket_start
        )
        SELECT
            pid,
            MAX(current_name) AS name,
            MAX(current_start) AS started_at,
            json_agg(
                json_build_object(
                    'timestamp', bucket_start,
                    'cpu', cpu,
                    'memory', memory_mb
                )
                ORDER BY bucket_start ASC
            ) AS samples
        FROM bucketed
        GROUP BY pid
        ORDER BY pid ASC`,
        [hostId, settings.seconds, settings.bucket]
    );

    return {
        host_id: hostId,
        range,
        sparklines: result.rows
    };
}
module.exports = {
    MAX_PROCESSES,
    PROCESS_STATES,
    normalizeState,
    sanitizeProcesses,
    sanitizeProcessEvents,
    sanitizeWatched,
    sanitizeGroups,
    sanitizeSnapshotMeta,
    resolveCollectedAt,
    saveHostProcesses,
    getHostProcesses,
    getHostProcessHistory,
    getHostProcessSparklines,
    getHostProcessEvents
};