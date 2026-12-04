const test = require('node:test');
const assert = require('node:assert/strict');

const {
    normalizeState,
    summarizeProcesses,
    groupProcesses,
    buildSnapshot,
    createProcessReporter
} = require('./process-snapshot');

const proc = (pid, name, cpu, memRssKb, state) => ({ pid, name, cpu, memRss: memRssKb, state });

test('takes the top processes by cpu and by memory without duplicates', () => {
    const list = [
        proc(1, 'cpu-hog', 90, 1024),
        proc(2, 'mem-hog', 1, 2048 * 1024),
        proc(3, 'both', 50, 1024 * 1024),
        proc(4, 'idle', 0, 10)
    ];

    const result = summarizeProcesses(list, { perSort: 2 });

    assert.deepEqual(
        result.map((p) => p.pid).sort(),
        [1, 2, 3]
    );
});

test('converts memory from KB to MB and rounds cpu', () => {
    const [entry] = summarizeProcesses([proc(7, ' node ', 12.3456, 51200, 'running')]);

    assert.deepEqual(entry, {
        pid: 7,
        name: 'node',
        cpu: 12.35,
        memory_mb: 50,
        state: 'running',
        ppid: null,
        user: null,
        started_at: null,
        threads: null,
        command: null
    });
});

test('skips entries without a pid or a name and treats bad numbers as 0', () => {
    const result = summarizeProcesses([
        null,
        { name: 'no-pid', cpu: 1 },
        { pid: 5, name: '  ', cpu: 1 },
        { pid: 6, name: 'bad-numbers', cpu: 'x', memRss: -5 }
    ]);

    assert.equal(result.length, 1);
    assert.equal(result[0].pid, 6);
    assert.equal(result[0].cpu, 0);
    assert.equal(result[0].memory_mb, 0);
    assert.equal(result[0].state, 'unknown');
});

test('returns an empty list when the input is not an array', () => {
    assert.deepEqual(summarizeProcesses(undefined), []);
    assert.deepEqual(summarizeProcesses({}), []);
});

test('uses the state reported by the OS, never one derived from cpu use', () => {
    const result = summarizeProcesses([
        proc(1, 'busy-but-asleep', 99, 1024, 'sleeping'),
        proc(2, 'idle-but-running', 0, 2048, 'running')
    ]);

    assert.equal(result.find((p) => p.pid === 1).state, 'sleeping');
    assert.equal(result.find((p) => p.pid === 2).state, 'running');
});

test('normalizes OS states and never invents one', () => {
    assert.equal(normalizeState('Running'), 'running');
    assert.equal(normalizeState(' sleeping '), 'sleeping');
    assert.equal(normalizeState('ready'), 'running');
    assert.equal(normalizeState('suspended blocked'), 'stopped');
    assert.equal(normalizeState('paging'), 'other');
    assert.equal(normalizeState('terminated'), 'other');
    assert.equal(normalizeState(''), 'unknown');
    assert.equal(normalizeState(undefined), 'unknown');
    assert.equal(normalizeState(42), 'unknown');
});

test('buildSnapshot counts every process, not only the reported ones', () => {
    const list = [
        proc(1, 'a', 90, 1024, 'running'),
        proc(2, 'b', 0, 1024, 'sleeping'),
        proc(3, 'c', 0, 1024, 'sleeping'),
        proc(4, 'd', 0, 1024, 'sleeping'),
        proc(5, 'e', 0, 1024),
        { pid: 6, name: '   ', cpu: 1 },
        null
    ];

    const snapshot = buildSnapshot({ all: 7, list }, { perSort: 1 });

    assert.equal(snapshot.total_count, 5);
    assert.deepEqual(snapshot.state_counts, { running: 1, sleeping: 3, unknown: 1 });
    assert.ok(snapshot.processes.length < snapshot.total_count);
});

test('buildSnapshot accepts a plain array and bad input', () => {
    assert.equal(buildSnapshot([proc(1, 'a', 1, 1)]).total_count, 1);
    assert.deepEqual(buildSnapshot(undefined), {
        total_count: 0,
        state_counts: {},
        processes: [],
        groups: []
    });
    assert.equal(buildSnapshot({ list: 'x' }).total_count, 0);
});

test('sends a snapshot with the collection time', async () => {
    const sent = [];
    const reporter = createProcessReporter({
        listProcesses: async () => ({
            all: 1,
            list: [proc(1, 'a', 1, 1024, 'running')]
        }),
        send: async (payload) => sent.push(payload),
        intervalMs: 30000,
        now: () => new Date('2026-11-22T10:00:00Z')
    });

    assert.equal(await reporter.tick(), true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].collected_at, '2026-11-22T10:00:00.000Z');
    assert.equal(sent[0].interval_ms, 30000);
    assert.equal(sent[0].total_count, 1);
    assert.deepEqual(sent[0].state_counts, { running: 1 });
    assert.equal(sent[0].processes[0].name, 'a');
    assert.equal(sent[0].processes[0].state, 'running');
});

test('warns once while sending keeps failing and again after a recovery', async () => {
    const warnings = [];
    let fail = true;
    const reporter = createProcessReporter({
        listProcesses: async () => [],
        send: async () => {
            if (fail) throw new Error('backend down');
        },
        intervalMs: 30000,
        logger: { warn: (message) => warnings.push(message) }
    });

    assert.equal(await reporter.tick(), false);
    assert.equal(await reporter.tick(), false);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /backend down/);

    fail = false;
    assert.equal(await reporter.tick(), true);

    fail = true;
    await reporter.tick();
    assert.equal(warnings.length, 2);
});

test('does not start a second run while one is still in progress', async () => {
    let release;
    let calls = 0;
    const reporter = createProcessReporter({
        listProcesses: () => {
            calls += 1;

            return new Promise((resolve) => {
                release = () => resolve([]);
            });
        },
        send: async () => {},
        intervalMs: 1000
    });

    const first = reporter.tick();

    assert.equal(await reporter.tick(), false);
    assert.equal(calls, 1);

    release();
    await first;
});

test('a failing process list never throws out of tick', async () => {
    const reporter = createProcessReporter({
        listProcesses: async () => {
            throw new Error('permission denied');
        },
        send: async () => {},
        intervalMs: 1000,
        logger: { warn() {} }
    });

    assert.equal(await reporter.tick(), false);
});

test('reports parent pid, user and start time', () => {
    const [entry] = summarizeProcesses([
        {
            ...proc(9, 'node', 1, 1024),
            parentPid: 1,
            user: ' deploy ',
            started: '2026-12-02 10:15:30'
        }
    ]);

    assert.equal(entry.ppid, 1);
    assert.equal(entry.user, 'deploy');
    // the OS time is local time
    assert.equal(entry.started_at, new Date(2026, 11, 2, 10, 15, 30).toISOString());
});

test('sends no command line unless asked, and redacts it when asked', () => {
    const list = [
        {
            ...proc(1, 'node', 1, 1024),
            path: '/usr/bin',
            command: 'node',
            params: 'app.js --token abc123'
        }
    ];

    assert.equal(summarizeProcesses(list)[0].command, null);
    assert.equal(
        summarizeProcesses(list, { includeCommand: true, platform: 'linux' })[0].command,
        '/usr/bin/node app.js --token ***'
    );

    const windows = [
        { ...proc(2, 'x.exe', 1, 1), command: '"C:\\x.exe" /quiet', path: 'C:\\x.exe' }
    ];

    assert.equal(
        summarizeProcesses(windows, { includeCommand: true, platform: 'win32' })[0].command,
        '"C:\\x.exe" /quiet'
    );
});

test('groups by name over every process, not only the top ones', () => {
    // 30 small chrome processes: none is in the top 2, together they lead
    const list = [
        proc(1, 'big-a', 9, 500 * 1024),
        proc(2, 'big-b', 8, 400 * 1024),
        ...Array.from({ length: 30 }, (_, i) => proc(100 + i, 'chrome', 1, 100 * 1024))
    ];

    const snapshot = buildSnapshot(list, { perSort: 2 });
    const chrome = snapshot.groups.find((group) => group.name === 'chrome');

    assert.ok(snapshot.processes.every((entry) => entry.name !== 'chrome'));
    assert.equal(snapshot.groups[0].name, 'chrome');
    assert.equal(chrome.count, 30);
    assert.equal(chrome.cpu, 30);
    assert.equal(chrome.memory_mb, 3000);
    assert.equal(chrome.processes.length, 5);
});

test('divides per-core CPU by the core count and never exceeds 100', () => {
    const list = [proc(1, 'a', 400, 1), proc(2, 'a', 600, 1)];

    assert.deepEqual(
        summarizeProcesses(list, { cpuDivisor: 8 }).map((entry) => entry.cpu).sort(),
        [50, 75].sort()
    );
    assert.equal(groupProcesses(list, { cpuDivisor: 8 })[0].cpu, 100);
});

test('the reporter normalizes CPU only where the OS reports it per core', async () => {
    const cpuFor = async (platform) => {
        let sent;
        const reporter = createProcessReporter({
            listProcesses: async () => [proc(1, 'a', 80, 1)],
            send: async (payload) => {
                sent = payload;
            },
            intervalMs: 1000,
            cpuCores: 8,
            platform
        });

        await reporter.tick();
        assert.equal(sent.cpu_cores, 8);

        return sent.processes[0].cpu;
    };

    assert.equal(await cpuFor('darwin'), 10);
    assert.equal(await cpuFor('linux'), 80);
    assert.equal(await cpuFor('win32'), 80);
});

test('adds thread counts to the processes and the group members', async () => {
    let sent;
    const asked = [];
    const reporter = createProcessReporter({
        listProcesses: async () => [proc(1, 'a', 1, 1), proc(2, 'b', 2, 2)],
        send: async (payload) => {
            sent = payload;
        },
        intervalMs: 1000,
        readThreads: async (pids) => {
            asked.push(...pids);

            return new Map([[1, 12]]);
        }
    });

    await reporter.tick();

    assert.deepEqual(asked.sort(), [1, 2]);
    assert.equal(sent.processes.find((p) => p.pid === 1).threads, 12);
    assert.equal(sent.processes.find((p) => p.pid === 2).threads, null);
    assert.equal(sent.groups.find((g) => g.name === 'a').processes[0].threads, 12);
});


test('process lifecycle establishes a baseline then reports starts and exits', async () => {
    const sent = [];
    let current = [
        { ...proc(1, 'first', 1, 1024), started: '2026-12-03 08:00:00' },
        { ...proc(2, 'second', 1, 1024), started: '2026-12-03 08:01:00' }
    ];

    const reporter = createProcessReporter({
        listProcesses: async () => ({ list: current }),
        send: async (payload) => sent.push(payload),
        intervalMs: 30000,
        now: () => new Date('2026-12-03T08:05:00Z')
    });

    assert.equal(await reporter.tick(), true);
    assert.deepEqual(sent[0].process_events, []);

    current = [
        { ...proc(1, 'first', 1, 1024), started: '2026-12-03 08:00:00' },
        { ...proc(3, 'third', 1, 1024), started: '2026-12-03 08:04:00' }
    ];

    assert.equal(await reporter.tick(), true);
    assert.deepEqual(
        sent[1].process_events.map((event) => [event.event_type, event.pid]),
        [['PROCESS_EXITED', 2], ['PROCESS_STARTED', 3]]
    );
});

test('process lifecycle detects PID reuse when start times differ', async () => {
    const sent = [];
    let current = [
        { ...proc(10, 'old-process', 1, 1024), started: '2026-12-03 08:00:00' }
    ];

    const reporter = createProcessReporter({
        listProcesses: async () => ({ list: current }),
        send: async (payload) => sent.push(payload),
        intervalMs: 30000
    });

    await reporter.tick();

    current = [
        { ...proc(10, 'new-process', 1, 1024), started: '2026-12-03 08:04:00' }
    ];

    await reporter.tick();

    assert.deepEqual(
        sent[1].process_events.map((event) => [event.event_type, event.name]),
        [
            ['PROCESS_EXITED', 'old-process'],
            ['PROCESS_STARTED', 'new-process']
        ]
    );
});

test('reuses the same event IDs after a failed send', async () => {
    const attempts = [];
    let fail = false;
    let current = [{ ...proc(1, 'first', 1, 1024) }];

    const reporter = createProcessReporter({
        listProcesses: async () => ({ list: current }),
        send: async (payload) => {
            attempts.push(payload);

            if (fail) throw new Error('response lost');
        },
        intervalMs: 30000,
        logger: { warn() {} }
    });

    await reporter.tick();

    current = [{ ...proc(2, 'second', 1, 1024) }];

    fail = true;
    assert.equal(await reporter.tick(), false);

    fail = false;
    assert.equal(await reporter.tick(), true);

    const failedEvents = attempts[1].process_events;
    const retriedEvents = attempts[2].process_events;

    assert.equal(failedEvents.length, 2);
    assert.deepEqual(
        retriedEvents.map((event) => event.event_id),
        failedEvents.map((event) => event.event_id)
    );
    assert.ok(retriedEvents.every((event) =>
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(event.event_id)
    ));
});
test('events from a failed send are delivered on the next one', async () => {
    const sent = [];
    let fail = false;
    let current = [{ ...proc(1, 'first', 1, 1024) }];

    const reporter = createProcessReporter({
        listProcesses: async () => ({ list: current }),
        send: async (payload) => {
            if (fail) throw new Error('backend unavailable');
            sent.push(payload);
        },
        intervalMs: 30000,
        logger: { warn() {} }
    });

    await reporter.tick();

    current = [{ ...proc(2, 'second', 1, 1024) }];
    fail = true;
    assert.equal(await reporter.tick(), false);

    fail = false;
    assert.equal(await reporter.tick(), true);

    assert.deepEqual(
        sent[1].process_events.map((event) => [event.event_type, event.pid]),
        [['PROCESS_EXITED', 1], ['PROCESS_STARTED', 2]]
    );
});
test('a start time that drifts by a second causes no start or exit event', async () => {
    const sent = [];
    let second = 0;
    const reporter = createProcessReporter({
        listProcesses: async () => [
            { ...proc(1, 'a', 1, 1), started: `2026-12-03 08:00:0${second}` }
        ],
        send: async (payload) => {
            sent.push(payload);
        },
        intervalMs: 30000
    });

    for (second of [0, 1, 0, 2]) await reporter.tick();

    assert.ok(sent.every((payload) => payload.process_events.length === 0));
    assert.equal(new Set(sent.map((p) => p.processes[0].started_at)).size, 1);
});

test('reports every process of the names the server watches', async () => {
    const sent = [];
    const busy = Array.from({ length: 40 }, (_, i) => proc(100 + i, 'busy', 50, 5000));
    const reporter = createProcessReporter({
        listProcesses: async () => [...busy, proc(7, 'Quiet', 0, 1)],
        send: async (payload) => {
            sent.push(payload);

            return { data: { watch_names: ['quiet', 'gone'] } };
        },
        intervalMs: 30000
    });

    await reporter.tick();
    await reporter.tick();

    assert.equal(sent[0].watched_names, undefined);
    assert.ok(sent[1].processes.every((entry) => entry.pid !== 7));
    assert.deepEqual(sent[1].watched_names, ['quiet', 'gone']);
    assert.deepEqual(sent[1].watched_processes.map((entry) => entry.pid), [7]);
});

test('leaves out a watched name too large to report completely', async () => {
    let sent;
    const many = Array.from({ length: 501 }, (_, i) => proc(i + 1, 'many', 0, 1));
    const reporter = createProcessReporter({
        listProcesses: async () => many,
        send: async (payload) => {
            sent = payload;

            return { data: { watch_names: ['many'] } };
        },
        intervalMs: 30000
    });

    await reporter.tick();
    await reporter.tick();

    assert.deepEqual(sent.watched_names, []);
    assert.deepEqual(sent.watched_processes, []);
});

test('a process that starts and exits during an outage gets both events', async () => {
    const sent = [];
    let fail = false;
    let current = [proc(1, 'steady', 1, 1)];
    const reporter = createProcessReporter({
        listProcesses: async () => current,
        send: async (payload) => {
            if (fail) throw new Error('down');
            sent.push(payload);
        },
        intervalMs: 30000,
        logger: { warn() {} }
    });

    await reporter.tick();

    fail = true;
    current = [proc(1, 'steady', 1, 1), proc(2, 'brief', 1, 1)];
    await reporter.tick();
    current = [proc(1, 'steady', 1, 1)];
    await reporter.tick();

    fail = false;
    await reporter.tick();

    assert.deepEqual(
        sent[1].process_events.map((event) => [event.event_type, event.pid]),
        [['PROCESS_STARTED', 2], ['PROCESS_EXITED', 2]]
    );
});

test('a long outage is bounded and drained in batches the server accepts', async () => {
    const sent = [];
    const warnings = [];
    let fail = false;
    let generation = 0;
    const longName = 'n'.repeat(255);
    // every tick replaces 400 processes: 800 events
    const reporter = createProcessReporter({
        listProcesses: async () =>
            Array.from({ length: 400 }, (_, i) =>
                proc(generation * 1000 + i + 1, longName, 1, 1)
            ),
        send: async (payload) => {
            if (fail) throw new Error('down');
            sent.push(payload);
        },
        intervalMs: 30000,
        logger: { warn: (message) => warnings.push(message) }
    });

    await reporter.tick();

    fail = true;
    for (generation = 1; generation <= 10; generation++) await reporter.tick();
    generation = 10;

    fail = false;
    let drained;

    do {
        await reporter.tick();
        drained = sent.at(-1).process_events.length === 0;
    } while (!drained && sent.length < 100);

    const events = sent.flatMap((payload) => payload.process_events);

    assert.ok(drained);
    assert.equal(events.length, 5000);
    assert.equal(new Set(events.map((event) => event.event_id)).size, 5000);
    assert.ok(sent.every((payload) => payload.process_events.length <= 500));
    assert.ok(sent.every(
        (payload) => Buffer.byteLength(JSON.stringify(payload)) < 1024 * 1024
    ));
    assert.equal(warnings.filter((message) => /queue is full/.test(message)).length, 1);
});

test('leaves out the processes the agent starts itself', async () => {
    const sent = [];
    let helperPid = 500;
    const child = (pid, name, parentPid, started) =>
        ({ ...proc(pid, name, 50, 1), parentPid, started });
    const reporter = createProcessReporter({
        // a new shell and ps on every read, as on Linux
        listProcesses: async () => {
            helperPid += 2;

            return [
                child(50, 'node', 1, '2026-12-04 08:00:00'),
                child(helperPid, 'sh', 50, '2026-12-04 09:00:00'),
                child(helperPid + 1, 'ps', helperPid, '2026-12-04 09:00:00'),
                // older than the agent: its dead parent had the agent's PID
                child(60, 'old-service', 50, '2026-12-01 08:00:00')
            ];
        },
        send: async (payload) => {
            sent.push(payload);
        },
        intervalMs: 30000,
        selfPid: 50,
        agentStartedAt: new Date(2026, 11, 4, 8, 0, 0).getTime()
    });

    await reporter.tick();
    await reporter.tick();

    assert.deepEqual(sent[1].process_events, []);
    assert.equal(sent[1].total_count, 2);
    assert.deepEqual(
        sent[1].processes.map((entry) => entry.name).sort(),
        ['node', 'old-service']
    );
});
