// Collects the busiest processes of this host and sends them to PulseIQ.
//
// A snapshot is "what is running right now", so it is not queued or retried:
// the next snapshot replaces it. Start and exit events are different: they wait
// in a bounded in-memory queue until the server accepts them. A failed send is
// logged once and the agent carries on, so process reporting can never get in
// the way of metrics.

const { randomUUID } = require('crypto');
const { redactCommand } = require('./command-redaction');

const DEFAULT_PER_SORT = 15;
// How many individual processes are sent inside each name group.
const GROUP_MEMBERS = 5;
const MAX_USER_LENGTH = 64;
// On Linux the start time is worked out from the elapsed time, so two reads of
// one process can differ by a second.
const START_TOLERANCE_MS = 2000;
// Limits for the processes reported because a watched-process rule names them.
const MAX_WATCHED_NAMES = 100;
const MAX_WATCHED_PROCESSES = 500;
// Limits for start and exit events. The server rejects bodies over 1 MB.
const MAX_QUEUED_EVENTS = 5000;
const MAX_EVENTS_PER_SEND = 500;
const MAX_PAYLOAD_BYTES = 900 * 1024;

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

// systeminformation gives the start time as local "YYYY-MM-DD HH:mm:ss".
function toStartedAt(value) {
    if (typeof value !== 'string' || !value.trim()) return null;

    const time = new Date(value.trim().replace(' ', 'T'));

    return Number.isNaN(time.getTime()) ? null : time.toISOString();
}

const listOf = (result) =>
    Array.isArray(result)
        ? result
        : Array.isArray(result?.list)
            ? result.list
            : [];

// Drops what the agent starts itself to collect data (ps, PowerShell and their
// children). They are new on every read and would fill the event list.
function withoutHelpers(result, selfPid, agentStartedAt) {
    const list = listOf(result);
    const children = new Map();

    for (const entry of list.filter(isValidEntry)) {
        const siblings = children.get(entry.parentPid) || [];

        siblings.push(entry);
        children.set(entry.parentPid, siblings);
    }

    const helpers = new Set();
    const parents = [selfPid];

    while (parents.length > 0) {
        for (const child of children.get(parents.pop()) || []) {
            if (child.pid === selfPid || helpers.has(child.pid)) continue;

            // Windows keeps the parent PID of a parent that has exited, so a
            // process older than the agent is not one of its helpers.
            const startedAt = toStartedAt(child.started);

            if (startedAt && Date.parse(startedAt) < agentStartedAt - START_TOLERANCE_MS) {
                continue;
            }

            helpers.add(child.pid);
            parents.push(child.pid);
        }
    }

    return list.filter((entry) => !helpers.has(entry?.pid));
}

// Keeps the first start time seen for a process while later reads stay within
// the tolerance, so the same process keeps the same identity.
function createStartTimeStabilizer(toleranceMs = START_TOLERANCE_MS) {
    let known = new Map();

    return (result) => {
        const next = new Map();

        const list = listOf(result).map((entry) => {
            if (!isValidEntry(entry)) return entry;

            const startedAt = toStartedAt(entry.started);

            if (!startedAt) return entry;

            const time = Date.parse(startedAt);
            const previous = known.get(entry.pid);

            if (previous && Math.abs(time - previous.time) <= toleranceMs) {
                next.set(entry.pid, previous);

                return { ...entry, started: previous.started };
            }

            next.set(entry.pid, { time, started: entry.started });

            return entry;
        });

        known = next;

        return list;
    };
}

// Every process whose name has a watched-process rule, however idle it is.
// `watched_names` lists the names that are complete: for those, a process that
// is not in `watched_processes` is not running.
function collectWatched(list, names, options = {}) {
    const settings = reportOptions({ ...options, includeCommand: false });
    const byName = new Map();

    for (const name of names) {
        byName.set(name.toLowerCase(), { name, entries: [] });
    }

    for (const entry of list.filter(isValidEntry)) {
        byName.get(entry.name.trim().toLowerCase())?.entries.push(entry);
    }

    const covered = [];
    const processes = [];

    for (const { name, entries } of byName.values()) {
        // A name that does not fit is left out whole, never reported in part.
        if (processes.length + entries.length > MAX_WATCHED_PROCESSES) continue;

        covered.push(name);
        processes.push(...entries.map((entry) => toReported(entry, settings)));
    }

    return { watched_names: covered, watched_processes: processes };
}

// On Windows `command` is already the whole command line. Elsewhere it is the
// executable name, with the directory in `path` and the arguments in `params`.
function commandLineOf(entry, platform) {
    const command = typeof entry.command === 'string' ? entry.command.trim() : '';

    if (platform === 'win32') {
        return command || (typeof entry.path === 'string' ? entry.path : '');
    }

    const executable = entry.path && command ? `${entry.path}/${command}` : command;

    return [executable, entry.params].filter(Boolean).join(' ');
}

// CPU is a share of the whole host (100 = every core busy). `cpuDivisor` is
// the core count on systems where the OS reports per-core percentages.
function toHostCpu(value, cpuDivisor) {
    return Math.min(toNumber(value) / cpuDivisor, 100);
}

function toReported(entry, { cpuDivisor, includeCommand, platform }) {
    const user = typeof entry.user === 'string' ? entry.user.trim() : '';

    return {
        pid: entry.pid,
        name: entry.name.trim(),
        cpu: Number(toHostCpu(entry.cpu, cpuDivisor).toFixed(2)),
        memory_mb: Math.round(toNumber(entry.memRss) / 1024),
        state: normalizeState(entry.state),
        ppid: Number.isSafeInteger(entry.parentPid) && entry.parentPid >= 0
            ? entry.parentPid
            : null,
        user: user ? user.slice(0, MAX_USER_LENGTH) : null,
        started_at: toStartedAt(entry.started),
        threads: null,
        command: includeCommand ? redactCommand(commandLineOf(entry, platform)) : null
    };
}

// The top entries by CPU followed by the top entries by memory, without
// duplicates, so a quiet but huge process still shows up.
function pickBusiest(items, perSort, cpuOf, memoryOf) {
    const byCpu = [...items].sort((a, b) => cpuOf(b) - cpuOf(a));
    const byMemory = [...items].sort((a, b) => memoryOf(b) - memoryOf(a));

    return [...new Set([...byCpu.slice(0, perSort), ...byMemory.slice(0, perSort)])];
}

const entryCpu = (entry) => toNumber(entry.cpu);
const entryMemory = (entry) => toNumber(entry.memRss);

function reportOptions({ cpuDivisor = 1, includeCommand = false, platform = process.platform } = {}) {
    return { cpuDivisor: cpuDivisor > 0 ? cpuDivisor : 1, includeCommand, platform };
}

// Builds the full OS inventory independently of the top-process dashboard list.
function buildProcessInventory(result) {
    const list = Array.isArray(result)
        ? result
        : Array.isArray(result?.list)
            ? result.list
            : [];

    const inventory = new Map();

    for (const entry of list.filter(isValidEntry)) {
        inventory.set(entry.pid, {
            pid: entry.pid,
            name: entry.name.trim(),
            started_at: toStartedAt(entry.started)
        });
    }

    return inventory;
}

function diffProcessInventory(previous, current, occurredAt) {
    if (previous === null) return [];

    const events = [];

    for (const [pid, oldProcess] of previous) {
        const newProcess = current.get(pid);

        if (
            !newProcess ||
            (
                oldProcess.started_at &&
                newProcess.started_at &&
                oldProcess.started_at !== newProcess.started_at
            )
        ) {
            events.push({
                event_type: 'PROCESS_EXITED',
                pid,
                name: oldProcess.name,
                started_at: oldProcess.started_at,
                occurred_at: occurredAt
            });
        }
    }

    for (const [pid, newProcess] of current) {
        const oldProcess = previous.get(pid);

        if (
            !oldProcess ||
            (
                oldProcess.started_at &&
                newProcess.started_at &&
                oldProcess.started_at !== newProcess.started_at
            )
        ) {
            events.push({
                event_type: 'PROCESS_STARTED',
                pid,
                name: newProcess.name,
                started_at: newProcess.started_at,
                occurred_at: occurredAt
            });
        }
    }

    return events;
}
// The oldest queued events that fit in one request next to the snapshot.
function takeEventBatch(queue, payload) {
    let bytes = Buffer.byteLength(JSON.stringify({ ...payload, process_events: [] }));
    const batch = [];

    for (const event of queue) {
        // + 1 for the comma between events
        bytes += Buffer.byteLength(JSON.stringify(event)) + 1;

        if (batch.length >= MAX_EVENTS_PER_SEND || bytes > MAX_PAYLOAD_BYTES) break;

        batch.push(event);
    }

    return batch;
}

// Takes the busiest processes by CPU and by memory. Memory is sent in MB;
// systeminformation reports memRss in KB.
function summarizeProcesses(list, options = {}) {
    const { perSort = DEFAULT_PER_SORT } = options;
    const processes = (Array.isArray(list) ? list : []).filter(isValidEntry);
    const settings = reportOptions(options);
    const chosen = new Map();

    for (const entry of pickBusiest(processes, perSort, entryCpu, entryMemory)) {
        if (!chosen.has(entry.pid)) {
            chosen.set(entry.pid, toReported(entry, settings));
        }
    }

    return [...chosen.values()];
}

// Adds up every process with the same name, then keeps the busiest names. This
// has to happen here: the backend only ever sees the top processes, and thirty
// small processes of one program would be missing from any total it built.
// Memory is the sum of resident sizes, so memory the processes share is
// counted once per process.
function groupProcesses(list, options = {}) {
    const { perSort = DEFAULT_PER_SORT, members = GROUP_MEMBERS } = options;
    const settings = reportOptions(options);
    const groups = new Map();

    for (const entry of (Array.isArray(list) ? list : []).filter(isValidEntry)) {
        const name = entry.name.trim();
        const group = groups.get(name) || { name, cpu: 0, memory: 0, entries: [] };

        group.cpu += toHostCpu(entry.cpu, settings.cpuDivisor);
        group.memory += toNumber(entry.memRss);
        group.entries.push(entry);
        groups.set(name, group);
    }

    return pickBusiest(
        [...groups.values()],
        perSort,
        (group) => group.cpu,
        (group) => group.memory
    ).map((group) => ({
        name: group.name,
        count: group.entries.length,
        cpu: Number(Math.min(group.cpu, 100).toFixed(2)),
        memory_mb: Math.round(group.memory / 1024),
        processes: pickBusiest(group.entries, members, entryCpu, entryMemory)
            .slice(0, members)
            .map((entry) => toReported(entry, settings))
    }));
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
        processes: summarizeProcesses(valid, options),
        groups: groupProcesses(valid, options)
    };
}

// Fills in thread counts for the reported processes only.
async function addThreadCounts(snapshot, readThreads) {
    const reported = [
        ...snapshot.processes,
        ...snapshot.groups.flatMap((group) => group.processes)
    ];

    const counts = await readThreads([...new Set(reported.map((entry) => entry.pid))]);

    for (const entry of reported) {
        entry.threads = counts.get(entry.pid) ?? null;
    }
}

function createProcessReporter({
    listProcesses,
    send,
    intervalMs,
    logger = console,
    now = () => new Date(),
    includeCommand = false,
    cpuCores = null,
    platform = process.platform,
    readThreads = null,
    selfPid = process.pid,
    agentStartedAt = Date.now() - process.uptime() * 1000
}) {
    // Linux and Windows already report CPU as a share of all cores; the others
    // (macOS, BSD) report it per core.
    const cpuDivisor = platform === 'linux' || platform === 'win32'
        ? 1
        : cpuCores || 1;
    let timer = null;
    let running = false;
    let warned = false;
    let previousInventory = null;
    let watchedNames = [];
    const stabilizeStartTimes = createStartTimeStabilizer();
    let queuedEvents = [];
    let droppingEvents = false;

    async function tick() {
        if (running) return false;

        running = true;

        try {
            const processResult = stabilizeStartTimes(
                withoutHelpers(await listProcesses(), selfPid, agentStartedAt)
            );
            const snapshot = buildSnapshot(processResult, {
                cpuDivisor,
                includeCommand,
                platform
            });
            const currentInventory = buildProcessInventory(processResult);
            const collectedAt = now().toISOString();
            const detectedEvents = diffProcessInventory(
                previousInventory,
                currentInventory,
                collectedAt
            );

            // The baseline moves on even if the send fails, so a process that
            // starts and exits during an outage still gets both events.
            previousInventory = currentInventory;

            for (const event of detectedEvents) {
                queuedEvents.push({ ...event, event_id: randomUUID() });
            }

            const overflow = queuedEvents.length - MAX_QUEUED_EVENTS;

            if (overflow > 0) {
                queuedEvents.splice(0, overflow);

                if (!droppingEvents) {
                    droppingEvents = true;
                    logger.warn(
                        `[PulseIQ Agent] Process event queue is full (${MAX_QUEUED_EVENTS}); dropping the oldest events`
                    );
                }
            }

            if (readThreads) {
                await addThreadCounts(snapshot, readThreads);
            }

            const watched = watchedNames.length > 0
                ? collectWatched(processResult, watchedNames, { cpuDivisor, platform })
                : {};

            const payload = {
                ...watched,
                collected_at: collectedAt,
                interval_ms: intervalMs,
                cpu_cores: cpuCores,
                ...snapshot
            };
            const processEvents = takeEventBatch(queuedEvents, payload);

            const response = await send({ ...payload, process_events: processEvents });

            // The server answers with the names its rules watch. Older servers
            // send nothing, which leaves the list as it is.
            const names = response?.data?.watch_names;

            if (Array.isArray(names)) {
                watchedNames = names
                    .filter((name) => typeof name === 'string' && name.trim())
                    .slice(0, MAX_WATCHED_NAMES);
            }

            // Only what was sent leaves the queue; the rest goes next time.
            queuedEvents = queuedEvents.slice(processEvents.length);
            if (queuedEvents.length === 0) droppingEvents = false;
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
    groupProcesses,
    buildSnapshot,
    createProcessReporter
};
