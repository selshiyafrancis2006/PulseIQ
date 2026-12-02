// Collects the busiest processes of this host and sends them to PulseIQ.
//
// A snapshot is "what is running right now", so it is not queued or retried:
// the next snapshot replaces it. A failed send is logged once and the agent
// carries on, so process reporting can never get in the way of metrics.

const DEFAULT_PER_SORT = 15;

// Process states as reported by the operating system (through
// systeminformation). Keep in sync with PROCESS_STATES in the backend's
// hostProcesses.service.js.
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

// Windows reports a few states under different names.
const STATE_ALIASES = {
    ready: 'running',
    'suspended blocked': 'stopped',
    'suspended ready': 'stopped'
};

function toNumber(value) {
    const number = Number(value);

    return Number.isFinite(number) && number >= 0 ? number : 0;
}

// Maps the OS state to one of PROCESS_STATES. A missing state is "unknown";
// a state we do not know (paging, dead, terminated, ...) is "other". The
// state is never guessed from CPU use.
function normalizeState(value) {
    if (typeof value !== 'string') return 'unknown';

    const state = value.trim().toLowerCase();

    if (!state) return 'unknown';
    if (STATE_ALIASES[state]) return STATE_ALIASES[state];

    return PROCESS_STATES.includes(state) ? state : 'other';
}

function isValidEntry(entry) {
    return (
        entry &&
        typeof entry === 'object' &&
        Number.isSafeInteger(entry.pid) &&
        typeof entry.name === 'string' &&
        entry.name.trim() !== ''
    );
}

// Takes the busiest processes by CPU and by memory (so a quiet but huge
// process still shows up), without duplicates. Memory is sent in MB;
// systeminformation reports memRss in KB.
function summarizeProcesses(list, { perSort = DEFAULT_PER_SORT } = {}) {
    const processes = (Array.isArray(list) ? list : []).filter(isValidEntry);

    const byCpu = [...processes].sort((a, b) => toNumber(b.cpu) - toNumber(a.cpu));
    const byMemory = [...processes].sort((a, b) => toNumber(b.memRss) - toNumber(a.memRss));

    const chosen = new Map();

    for (const entry of [...byCpu.slice(0, perSort), ...byMemory.slice(0, perSort)]) {
        if (!chosen.has(entry.pid)) {
            chosen.set(entry.pid, {
                pid: entry.pid,
                name: entry.name.trim(),
                cpu: Number(toNumber(entry.cpu).toFixed(2)),
                memory_mb: Math.round(toNumber(entry.memRss) / 1024),
                state: normalizeState(entry.state)
            });
        }
    }

    return [...chosen.values()];
}

// Counts every valid process of the host, not only the reported top entries,
// so the page can show the real total and how many are in each state.
function buildSnapshot(result, options) {
    const list = Array.isArray(result)
        ? result
        : Array.isArray(result?.list)
            ? result.list
            : [];

    const valid = list.filter(isValidEntry);
    const stateCounts = {};

    for (const entry of valid) {
        const state = normalizeState(entry.state);

        stateCounts[state] = (stateCounts[state] || 0) + 1;
    }

    return {
        total_count: valid.length,
        state_counts: stateCounts,
        processes: summarizeProcesses(valid, options)
    };
}

function createProcessReporter({
    listProcesses,
    send,
    intervalMs,
    logger = console,
    now = () => new Date()
}) {
    let timer = null;
    let running = false;
    let warned = false;

    async function tick() {
        if (running) return false;

        running = true;

        try {
            const snapshot = buildSnapshot(await listProcesses());

            await send({
                collected_at: now().toISOString(),
                interval_ms: intervalMs,
                ...snapshot
            });

            warned = false;

            return true;
        } catch (error) {
            if (!warned) {
                warned = true;
                logger.warn(
                    `[PulseIQ Agent] Could not send the process list: ${error.message}. Will keep trying every ${Math.round(intervalMs / 1000)}s.`
                );
            }

            return false;
        } finally {
            running = false;
        }
    }

    return {
        tick,

        start() {
            if (timer) return;

            tick();
            timer = setInterval(tick, intervalMs);
        },

        stop() {
            clearInterval(timer);
            timer = null;
        }
    };
}

module.exports = {
    PROCESS_STATES,
    normalizeState,
    summarizeProcesses,
    buildSnapshot,
    createProcessReporter
};
