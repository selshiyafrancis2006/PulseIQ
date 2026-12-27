const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createLogTailer, parseLogFiles, parseLine } = require('./log-tail');

const quiet = { warn() {}, error() {} };

function setup(t, options = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tail-'));
    const file = path.join(dir, 'app.log');
    const sent = [];
    const state = { failWith: null, time: Date.now() };
    const tailers = [];

    const make = () => {
        const tailer = createLogTailer({
            files: [{ path: file, service: 'app' }],
            positionsFile: path.join(dir, 'positions.json'),
            startAt: 'beginning',
            logger: quiet,
            now: () => state.time,
            send: async (events) => {
                if (state.failWith) {
                    throw Object.assign(new Error('failed'), { response: { status: state.failWith } });
                }
                sent.push(...events);
            },
            ...options
        });

        tailers.push(tailer);
        return tailer;
    };

    t.after(async () => {
        for (const tailer of tailers) await tailer.stop();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    const drain = async (tailer) => {
        for (let i = 0; i < 8; i += 1) {
            state.time += 120000;
            await tailer.tick();
        }
    };

    return {
        dir, file, sent, state, make, drain,
        messages: () => sent.map((event) => event.message),
        append: (text) => fs.appendFileSync(file, text)
    };
}

test('sends only complete lines, once', async (t) => {
    const s = setup(t);
    const tailer = s.make();

    s.append('one\ntwo\nthr');
    await s.drain(tailer);
    s.append('ee\n');
    await s.drain(tailer);

    assert.deepStrictEqual(s.messages(), ['one', 'two', 'three']);
});

test('skips history by default but reads files created later', async (t) => {
    const s = setup(t, { startAt: 'end' });

    s.append('history\n');
    const tailer = s.make();
    await tailer.tick();
    s.append('new\n');
    await s.drain(tailer);

    assert.deepStrictEqual(s.messages(), ['new']);
});

test('finishes the old file after a rename', async (t) => {
    const s = setup(t);
    const tailer = s.make();

    s.append('a\n');
    await s.drain(tailer);
    s.append('b\nunterminated');
    fs.renameSync(s.file, `${s.file}.1`);
    s.append('c\n');
    await s.drain(tailer);

    assert.deepStrictEqual(s.messages(), ['a', 'b', 'unterminated', 'c']);
});

test('catches up on a rotation that happened while stopped', async (t) => {
    const s = setup(t);
    const first = s.make();

    s.append('a\n');
    await s.drain(first);
    await first.stop();
    s.append('b\n');
    fs.renameSync(s.file, `${s.file}.1`);
    s.append('c\n');
    await s.drain(s.make());

    assert.deepStrictEqual(s.messages(), ['a', 'b', 'c']);
});

test('starts over when the file is truncated', async (t) => {
    const s = setup(t);
    const tailer = s.make();

    s.append('first line\nsecond line\n');
    await s.drain(tailer);
    fs.truncateSync(s.file, 0);
    s.append('after\n');
    await s.drain(tailer);

    assert.deepStrictEqual(s.messages(), ['first line', 'second line', 'after']);
});

test('keeps lines through an outage and a restart', async (t) => {
    const s = setup(t);
    const first = s.make();

    s.state.failWith = 503;
    s.append('a\nb\n');
    await s.drain(first);
    await first.stop();
    assert.deepStrictEqual(s.sent, []);

    s.state.failWith = null;
    await s.drain(s.make());

    assert.deepStrictEqual(s.messages(), ['a', 'b']);
});

test('a resent line keeps its event id', async (t) => {
    const s = setup(t);
    const ids = [];
    let fail = true;
    const tailer = createLogTailer({
        files: [{ path: s.file, service: 'app' }],
        positionsFile: path.join(s.dir, 'ids.json'),
        startAt: 'beginning',
        logger: quiet,
        now: () => s.state.time,
        send: async (events) => {
            ids.push(events[0].event_id);
            if (fail) {
                fail = false;
                throw new Error('lost reply');
            }
        }
    });

    s.append('a\n');
    await s.drain(tailer);
    await tailer.stop();

    assert.strictEqual(ids.length, 2);
    assert.strictEqual(ids[0], ids[1]);
});

test('skips a batch the server will never accept', async (t) => {
    const s = setup(t);
    const tailer = s.make();

    s.state.failWith = 400;
    s.append('bad\n');
    await s.drain(tailer);
    s.state.failWith = null;
    s.append('good\n');
    await s.drain(tailer);

    assert.deepStrictEqual(s.messages(), ['good']);
});

test('cuts an oversized line and carries on', async (t) => {
    const s = setup(t);
    const tailer = s.make();

    s.append(`${'x'.repeat(600000)}\nnext\n`);
    await s.drain(tailer);

    assert.deepStrictEqual(s.messages().map((m) => m.length), [8000, 4]);
});

test('reads levels, times and fields, and redacts secrets', () => {
    const json = parseLine(
        JSON.stringify({ level: 50, msg: 'boom', time: 0, password: 'hunter2', order: 7 }),
        'app'
    );

    assert.strictEqual(json.level, 'ERROR');
    assert.strictEqual(json.timestamp, '1970-01-01T00:00:00.000Z');
    assert.deepStrictEqual(json.attributes, { password: '[REDACTED]', order: 7 });

    const plain = parseLine('2026-01-01 WARN token=abc123 expired', 'app');

    assert.strictEqual(plain.level, 'WARN');
    assert.ok(!plain.message.includes('abc123'));
});

test('parses LOG_FILES', () => {
    const [named, plain] = parseLogFiles('api=/var/log/a.log, /var/log/worker.log');

    assert.strictEqual(named.service, 'api');
    assert.strictEqual(plain.service, 'worker');
});
