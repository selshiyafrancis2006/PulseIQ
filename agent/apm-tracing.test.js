const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const tracing = require('./apm-tracing');
const createApmMiddleware = require('./apm-middleware');

beforeEach(() => tracing.resetForTests());

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const PARENT_ID = '00f067aa0ba902b7';

function listen(handler) {
    return new Promise((resolve) => {
        const server = http.createServer(handler);
        server.listen(0, '127.0.0.1', () => resolve(server));
    });
}

const close = (server) => new Promise((resolve) => server.close(resolve));

function get(url, headers = {}) {
    return new Promise((resolve, reject) => {
        http.get(url, { headers }, (res) => {
            let body = '';
            res.on('data', (c) => (body += c));
            res.on('end', () => resolve({ status: res.statusCode, body }));
        }).on('error', reject);
    });
}

// ---------- W3C traceparent ----------

test('parseTraceparent accepts a valid header', () => {
    const parsed = tracing.parseTraceparent(`00-${TRACE_ID}-${PARENT_ID}-01`);

    assert.deepEqual(parsed, { traceId: TRACE_ID, parentId: PARENT_ID, sampled: true });
    assert.equal(tracing.parseTraceparent(`00-${TRACE_ID}-${PARENT_ID}-00`).sampled, false);
});

test('parseTraceparent rejects malformed and forbidden values', () => {
    const bad = [
        undefined,
        '',
        'garbage',
        `ff-${TRACE_ID}-${PARENT_ID}-01`,
        `00-${'0'.repeat(32)}-${PARENT_ID}-01`,
        `00-${TRACE_ID}-${'0'.repeat(16)}-01`,
        `00-${TRACE_ID.slice(1)}-${PARENT_ID}-01`
    ];

    for (const value of bad) {
        assert.equal(tracing.parseTraceparent(value), null, String(value));
    }
});

test('startRequest continues an incoming trace and creates a fresh one otherwise', () => {
    const continued = tracing.startRequest(`00-${TRACE_ID}-${PARENT_ID}-01`);
    assert.equal(continued.trace.traceId, TRACE_ID);
    assert.equal(continued.trace.parentSpanId, PARENT_ID);
    assert.match(continued.trace.rootSpanId, /^[0-9a-f]{16}$/);

    const fresh = tracing.startRequest(undefined);
    assert.match(fresh.trace.traceId, /^[0-9a-f]{32}$/);
    assert.equal(fresh.trace.parentSpanId, null);
});

// ---------- spans ----------

test('span() nests, records errors and rethrows', async () => {
    const store = tracing.startRequest(undefined);

    await tracing.runWithContext(store, async () => {
        await tracing.span('outer', async () => {
            await tracing.span('inner', async () => 1);
        });

        await assert.rejects(
            tracing.span('boom', async () => {
                throw new TypeError('bad thing');
            }),
            /bad thing/
        );
    });

    const byName = Object.fromEntries(store.trace.spans.map((s) => [s.name, s]));

    assert.equal(byName.inner.parent_id, byName.outer.span_id);
    assert.equal(byName.outer.parent_id, store.trace.rootSpanId);
    assert.equal(byName.boom.status, 'error');
    assert.equal(store.trace.error.class, 'TypeError');
    assert.match(store.trace.error.stack, /TypeError: bad thing/);
});

test('span() is a pass-through outside a request', async () => {
    assert.equal(await tracing.span('x', async () => 42), 42);
    assert.equal(tracing.span('y', () => 7), 7);
});

test('span count is bounded', () => {
    const store = tracing.startRequest(undefined);

    tracing.runWithContext(store, () => {
        for (let i = 0; i < tracing.MAX_SPANS_PER_TRACE + 10; i += 1) {
            tracing.span(`s${i}`, () => i);
        }
    });

    assert.equal(store.trace.spans.length, tracing.MAX_SPANS_PER_TRACE);
    assert.equal(store.trace.droppedSpans, 10);
});

test('error stack is truncated', () => {
    const err = new Error('x'.repeat(5000));
    err.stack = `Error: ${'x'.repeat(5000)}\n` + 'at f (file.js:1:1)\n'.repeat(100);

    const normalized = tracing.normalizeError(err);

    assert.ok(normalized.stack.length <= 4000);
    assert.ok(normalized.message.length <= 1000);
});

// ---------- tail sampling ----------

function finish(store, overrides = {}) {
    return tracing.finishRequest(store, {
        name: 'GET /x',
        statusCode: 200,
        durationMs: 20,
        ...overrides
    });
}

test('tail sampling: fast successful unsampled requests drop span detail', () => {
    tracing.configure({ sampleRate: 0 });
    const fields = finish(tracing.startRequest(undefined));

    assert.equal(fields.spans, undefined);
    assert.match(fields.trace_id, /^[0-9a-f]{32}$/);
});

test('tail sampling: errors, slow requests and sampled requests keep spans', () => {
    tracing.configure({ sampleRate: 0, slowMs: 500 });

    assert.ok(finish(tracing.startRequest(undefined), { statusCode: 503 }).spans);
    assert.ok(finish(tracing.startRequest(undefined), { durationMs: 900 }).spans);
    assert.ok(finish(tracing.startRequest(undefined), { aborted: true }).spans);

    const withError = tracing.startRequest(undefined);
    tracing.captureError(new Error('e'), { trace: withError.trace });
    assert.ok(finish(withError).spans);

    tracing.configure({ sampleRate: 1 });
    assert.ok(finish(tracing.startRequest(undefined)).spans);

    // Upstream said "sampled": honor it even with a local rate of 0.
    tracing.configure({ sampleRate: 0 });
    assert.ok(finish(tracing.startRequest(`00-${TRACE_ID}-${PARENT_ID}-01`)).spans);
});

test('kept traces include the root http span first', () => {
    tracing.configure({ sampleRate: 1 });
    const store = tracing.startRequest(`00-${TRACE_ID}-${PARENT_ID}-01`);
    const fields = finish(store, { name: 'GET /widgets/:id' });

    assert.equal(fields.spans[0].kind, 'http');
    assert.equal(fields.spans[0].span_id, store.trace.rootSpanId);
    assert.equal(fields.spans[0].parent_id, PARENT_ID);
    assert.equal(fields.spans[0].name, 'GET /widgets/:id');
    assert.equal(fields.parent_span_id, PARENT_ID);
});

// ---------- SQL summaries ----------

test('summarizeSql strips literals so values never leave the process', () => {
    const sql = tracing.summarizeSql(
        "SELECT * FROM users WHERE email = 'a@b.com' AND id = 42   AND x = 'it''s'"
    );

    assert.equal(sql, 'SELECT * FROM users WHERE email = ? AND id = ? AND x = ?');
});

// ---------- pg wrapper ----------

test('instrumentPg records db spans for promise and callback styles', async () => {
    class Client {
        query(text, cb) {
            if (typeof cb === 'function') {
                setImmediate(() => cb(null, { rows: [] }));
                return undefined;
            }
            if (/fail/.test(text)) return Promise.reject(new Error('db down'));
            return Promise.resolve({ rows: [] });
        }
    }

    assert.equal(tracing.instrumentPg({ Client }), true);

    const store = tracing.startRequest(undefined);

    await tracing.runWithContext(store, async () => {
        const client = new Client();
        await client.query('SELECT 1');
        await new Promise((resolve) => client.query('SELECT 2', resolve));
        await assert.rejects(client.query('SELECT fail'), /db down/);
    });

    // Let the rejection handler attached by the wrapper run.
    await new Promise((resolve) => setImmediate(resolve));

    const dbSpans = store.trace.spans.filter((s) => s.kind === 'db');
    assert.equal(dbSpans.length, 3);
    assert.equal(dbSpans.filter((s) => s.status === 'error').length, 1);
    assert.equal(store.trace.error.message, 'db down');
});

// ---------- end to end: middleware + outbound http + fetch ----------

test('middleware reports trace ids, outbound spans and propagates traceparent', async () => {
    const received = [];

    // Fake PulseIQ backend
    const backend = await listen((req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
            received.push(...(JSON.parse(body).traces || []));
            res.statusCode = 201;
            res.end('{}');
        });
    });

    // Downstream service we call; echoes the traceparent it received
    const downstream = await listen((req, res) => {
        res.end(String(req.headers.traceparent || ''));
    });

    const backendUrl = `http://127.0.0.1:${backend.address().port}`;
    const downstreamUrl = `http://127.0.0.1:${downstream.address().port}/orders?secret=1`;

    const apm = createApmMiddleware({
        backendUrl,
        apiKey: 'test-key',
        traceSampleRate: 1,
        flushIntervalMs: 10
    });

    const app = await listen((req, res) => {
        apm(req, res, async () => {
            try {
                const echoed = await get(downstreamUrl);
                const viaFetch = await fetch(downstreamUrl.replace('/orders', '/fetched'));
                await viaFetch.text();
                res.end(echoed.body);
            } catch (err) {
                res.statusCode = 500;
                res.end(err.message);
            }
        });
    });

    try {
        const incoming = `00-${TRACE_ID}-${PARENT_ID}-01`;
        const { body: echoedHeader } = await get(
            `http://127.0.0.1:${app.address().port}/checkout`,
            { traceparent: incoming }
        );

        // Wait for the fire-and-forget report.
        for (let i = 0; i < 50 && received.length === 0; i += 1) {
            await new Promise((resolve) => setTimeout(resolve, 20));
        }

        assert.equal(received.length, 1, 'exactly one trace reported (backend calls not traced)');

        const payload = received[0];
        assert.equal(payload.trace_id, TRACE_ID);
        assert.equal(payload.parent_span_id, PARENT_ID);

        const root = payload.spans.find((s) => s.kind === 'http');
        assert.equal(root.span_id, payload.span_id);

        const outbound = payload.spans.filter((s) => s.kind === 'outbound');
        assert.equal(outbound.length, 2);
        assert.ok(outbound.every((s) => s.parent_id === payload.span_id));
        assert.ok(outbound.every((s) => !s.name.includes('secret=1')), 'query string stripped');

        // The downstream service saw our trace id with a new parent (the outbound span).
        const echoed = tracing.parseTraceparent(echoedHeader);
        assert.equal(echoed.traceId, TRACE_ID);
        assert.ok(outbound.some((s) => s.span_id === echoed.parentId));
    } finally {
        await Promise.all([close(app), close(downstream), close(backend)]);
    }
});

test('errorHandler records the exception behind a 500', async () => {
    const received = [];

    const backend = await listen((req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
            received.push(...(JSON.parse(body).traces || []));
            res.statusCode = 201;
            res.end('{}');
        });
    });

    const apm = createApmMiddleware({
        backendUrl: `http://127.0.0.1:${backend.address().port}`,
        apiKey: 'k',
        traceSampleRate: 0,
        flushIntervalMs: 10
    });
    const onError = createApmMiddleware.errorHandler();

    const app = await listen((req, res) => {
        apm(req, res, () => {
            const err = new RangeError('exploded');
            onError(err, req, res, () => {
                res.statusCode = 500;
                res.end('fail');
            });
        });
    });

    try {
        await get(`http://127.0.0.1:${app.address().port}/boom`);

        for (let i = 0; i < 50 && received.length === 0; i += 1) {
            await new Promise((resolve) => setTimeout(resolve, 20));
        }

        assert.equal(received[0].error.class, 'RangeError');
        assert.equal(received[0].error.message, 'exploded');
        assert.ok(received[0].spans, 'errors always keep span detail even at sampleRate 0');
    } finally {
        await Promise.all([close(app), close(backend)]);
    }
});
