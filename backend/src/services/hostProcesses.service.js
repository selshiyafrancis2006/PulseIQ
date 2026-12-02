const pool = require('../config/db');

// Latest process snapshot of each host, sent by the agent. It is a picture of
// "right now", not a time series, so one row per host is replaced each time.

const MAX_PROCESSES = 50;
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
        const name = typeof entry.name === 'string' ? entry.name.trim() : '';
        const cpu = toNonNegativeNumber(entry.cpu, 10000);
        const memoryMb = toNonNegativeNumber(entry.memory_mb, 100000000);

        if (!Number.isSafeInteger(pid) || pid < 0 || !name) continue;
        if (cpu === null || memoryMb === null) continue;
        if (seen.has(pid)) continue;

        seen.add(pid);
        processes.push({
            pid,
            name: name.slice(0, 255),
            cpu: Number(cpu.toFixed(2)),
            memory_mb: Math.round(memoryMb),
            state: normalizeState(entry.state)
        });
    }

    return processes;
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

    return { totalCount, stateCounts, intervalMs };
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
            (host_id, collected_at, processes, total_count, state_counts, interval_ms, updated_at)
         VALUES ($1, $2, $3::jsonb, $4, $5::jsonb, $6, NOW())
         ON CONFLICT (host_id) DO UPDATE
            SET collected_at = EXCLUDED.collected_at,
                processes = EXCLUDED.processes,
                total_count = EXCLUDED.total_count,
                state_counts = EXCLUDED.state_counts,
                interval_ms = EXCLUDED.interval_ms,
                updated_at = NOW()
            WHERE host_processes.collected_at <= EXCLUDED.collected_at
         RETURNING host_id`,
        [
            hostId,
            collectedAt,
            JSON.stringify(processes),
            meta.totalCount ?? null,
            meta.stateCounts ? JSON.stringify(meta.stateCounts) : null,
            meta.intervalMs ?? null
        ]
    );

    return result.rowCount > 0;
}

// Returns null when the host does not exist or belongs to another user.
async function getHostProcesses(hostId, userId) {
    const result = await pool.query(
        `SELECT h.id, hp.collected_at, hp.processes,
                hp.total_count, hp.state_counts, hp.interval_ms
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
        processes: stored.map((process) => ({
            pid: process.pid,
            name: process.name,
            cpu: process.cpu,
            memory: process.memory_mb,
            status: normalizeState(process.state)
        }))
    };
}

module.exports = {
    MAX_PROCESSES,
    PROCESS_STATES,
    normalizeState,
    sanitizeProcesses,
    sanitizeSnapshotMeta,
    resolveCollectedAt,
    saveHostProcesses,
    getHostProcesses
};