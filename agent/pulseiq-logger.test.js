const test = require('node:test');
const assert = require('node:assert');
const { createLogger } = require('./pulseiq-logger');

const quiet = { warn() {} };

test('sends structured, redacted events in batches', async () => {
    const batches = [];
    const log = createLogger({ service: 'api', logger: quiet, send: async (logs) => batches.push(logs) });

    for (let i = 0; i < 250; i += 1) log.info(`event ${i}`);
    log.error('failed password=hunter2', { error: new Error('token=abc'), trace_id: 'a'.repeat(32) });
    await log.shutdown();

    assert.deepStrictEqual(batches.map((batch) => batch.length), [200, 51]);

    const last = batches[1][50];

    assert.strictEqual(last.level, 'ERROR');
    assert.strictEqual(last.trace_id, 'a'.repeat(32));
    assert.ok(!JSON.stringify(last).includes('hunter2'));
    assert.ok(!JSON.stringify(last).includes('token=abc'));
});

test('keeps events after a failed send and retries them in order', async () => {
    const sent = [];
    let fail = true;
    const log = createLogger({
        logger: quiet,
        send: async (logs) => {
            if (fail) throw new Error('down');
            sent.push(...logs.map((event) => event.message));
        }
    });

    log.info('a');
    assert.strictEqual(await log.flush(), false);
    log.info('b');
    fail = false;
    await log.shutdown();

    assert.deepStrictEqual(sent, ['a', 'b']);
});

test('drops refused batches and the oldest events when full', async () => {
    const log = createLogger({
        logger: quiet,
        maxBufferSize: 2,
        send: async () => { throw Object.assign(new Error('bad'), { status: 400 }); }
    });

    log.info('a');
    log.info('b');
    log.info('c');
    assert.deepStrictEqual(log.stats(), { buffered: 2, dropped: 1 });

    await log.shutdown();
    assert.deepStrictEqual(log.stats(), { buffered: 0, dropped: 3 });
});

test('honours the minimum level and does nothing when unconfigured', async () => {
    const sent = [];
    const log = createLogger({ level: 'warn', logger: quiet, send: async (logs) => sent.push(...logs) });

    log.debug('no');
    log.warn('yes');
    await log.shutdown();
    assert.deepStrictEqual(sent.map((event) => event.message), ['yes']);

    const off = createLogger({ backendUrl: '', apiKey: '', logger: quiet });

    off.error('ignored');
    assert.strictEqual(off.stats().buffered, 0);
});
