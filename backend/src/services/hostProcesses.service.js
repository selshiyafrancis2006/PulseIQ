const pool = require('../config/db');

// Latest process snapshot of each host, sent by the agent. It is a picture of
// "right now", not a time series, so one row per host is replaced each time.

const MAX_PROCESSES = 50;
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
function sanitizeProcesses(raw) {
    if (!Array.isArray(raw)) return [];

    const seen = new Set();
    const processes = [];

    for (const entry of raw) {
        if (processes.length >= MAX_PROCESSES) break;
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
async function saveHostProcesses(hostId, collectedAt, processes, meta = {}) {
    const result = await pool.query(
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

    return result.rowCount > 0;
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

module.exports = {
    MAX_PROCESSES,
    PROCESS_STATES,
    normalizeState,
    sanitizeProcesses,
    sanitizeGroups,
    sanitizeSnapshotMeta,
    resolveCollectedAt,
    saveHostProcesses,
    getHostProcesses
};