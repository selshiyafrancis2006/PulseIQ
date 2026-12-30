const {
    app,
    pool,
    request,
    resetDb,
    createUser,
    authHeader
} = require('./helpers');
const tracing = require('../src/services/tracing.service');

const TRACE_A = '4bf92f3577b34da6a3ce929d0e0e4736';
const TRACE_B = '0af7651916cd43dd8448eb211c80319c';
const ROOT = '00f067aa0ba902b7';
const CHILD_DB = 'b7ad6b7169203331';
const CHILD_HTTP = 'c7ad6b7169203332';

let owner;
let other;
let host;

const registerHost = async (user, name) => {
    const res = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name });

    expect(res.status).toBe(201);

    return { id: res.body.id, apiKey: res.body.api_key };
};

const sendTrace = (body, key = host.apiKey) =>
    request(app).post('/api/agent/traces').set('x-api-key', key).send(body);

const getDetail = (ref, hostId = host.id, user = owner) =>
    request(app)
        .get(`/api/apm/traces/${ref}`)
        .query(hostId === null ? {} : { host_id: hostId })
        .set(authHeader(user.token));

const getErrors = (query, user = owner) =>
    request(app)
        .get('/api/apm/errors')
        .query({ host_id: host.id, ...query })
        .set(authHeader(user.token));

const baseTrace = (overrides = {}) => ({
    method: 'GET',
    route: '/orders/:id',
    status_code: 200,
    duration_ms: 120,
    ...overrides
});

const tracedBody = (overrides = {}) =>
    baseTrace({
        trace_id: TRACE_A,
        span_id: ROOT,
        spans: [
            {
                span_id: ROOT,
                parent_id: null,
                kind: 'http',
                name: 'GET /orders/:id',
                duration_ms: 120,
                start_offset_ms: 0,
                status: 'ok'
            },
            {
                span_id: CHILD_HTTP,
                parent_id: ROOT,
                kind: 'outbound',
                name: 'GET payments.internal/charge',
                duration_ms: 60,
                start_offset_ms: 50,
                status: 'ok',
                attributes: { 'http.status_code': 200 }
            },
            {
                span_id: CHILD_DB,
                parent_id: ROOT,
                kind: 'db',
                name: 'SELECT * FROM orders WHERE id = ?',
                duration_ms: 15,
                start_offset_ms: 10,
                status: 'ok'
            }
        ],
        ...overrides
    });

beforeAll(async () => {
    await resetDb();
    owner = await createUser();
    other = await createUser();
    host = await registerHost(owner, 'trace-host');
});

afterAll(async () => {
    await pool.end();
});

// ---------- pure validation ----------

describe('trace field validation', () => {
    test('extractTraceFields keeps valid ids and nulls invalid ones', () => {
        expect(
            tracing.extractTraceFields({
                trace_id: TRACE_A.toUpperCase(),
                span_id: ROOT,
                parent_span_id: 'nope'
            })
        ).toEqual({ trace_id: TRACE_A, span_id: ROOT, parent_span_id: null });

        expect(tracing.extractTraceFields({ trace_id: 'x' })).toEqual({
            trace_id: null,
            span_id: null,
            parent_span_id: null
        });

        expect(
            tracing.extractTraceFields({ trace_id: '0'.repeat(32), span_id: ROOT }).trace_id
        ).toBeNull();
    });

    test('sanitizeSpans drops invalid spans, dedupes ids and caps the count', () => {
        const good = tracedBody().spans[1];

        const spans = tracing.sanitizeSpans([
            good,
            good,
            { ...good, span_id: 'bad' },
            { ...good, span_id: 'd7ad6b7169203333', kind: 'weird' },
            { ...good, span_id: 'e7ad6b7169203334', duration_ms: -1 },
            { ...good, span_id: 'f7ad6b7169203335', name: '   ' },
            null,
            'text'
        ]);

        expect(spans).toHaveLength(1);

        const many = Array.from({ length: 80 }, (_, i) => ({
            ...good,
            span_id: i.toString(16).padStart(16, 'a')
        }));
        expect(tracing.sanitizeSpans(many)).toHaveLength(tracing.MAX_SPANS_PER_TRACE);
    });

    test('sanitizeSpans redacts secrets in nested span attributes', () => {
        const sanitized = tracing.sanitizeSpans([{
            span_id: '1234567890abcdef',
            kind: 'http',
            name: 'GET /users',
            duration_ms: 25,
            start_offset_ms: 5,
            attributes: {
                api_key: 'supersecretvalue',
                nested: {
                    password: 'hiddenpassword',
                    message: 'Authorization: Bearer abcdefghijklmnop'
                },
                status_code: 200
            }
        }]);

        expect(sanitized).toHaveLength(1);

        const attributes = JSON.parse(sanitized[0].attributes);

        expect(attributes.api_key).toBe('[REDACTED]');
        expect(attributes.nested.password).toBe('[REDACTED]');
        expect(attributes.nested.message).toContain('[REDACTED]');
        expect(attributes.nested.message).not.toContain('abcdefghijklmnop');
        expect(attributes.status_code).toBe(200);
    });
    test('sanitizeError redacts credentials from exception messages and stacks', () => {
        const sanitized = tracing.sanitizeError({
            class: 'TypeError',
            message: 'Authorization: Bearer abcdefghijklmnop api_key=supersecretvalue',
            stack: 'Error: failed https://user:password@example.com/resource'
        });

        expect(sanitized.error_class).toBe('TypeError');

        expect(sanitized.message).toContain('[REDACTED]');
        expect(sanitized.message).not.toContain('abcdefghijklmnop');
        expect(sanitized.message).not.toContain('supersecretvalue');

        expect(sanitized.stack).toContain('[REDACTED]');
        expect(sanitized.stack).not.toContain('user:password');
    });

    test('sanitizeError preserves existing field length limits', () => {
        const sanitized = tracing.sanitizeError({
            class: 'E'.repeat(150),
            message: 'M'.repeat(1500),
            stack: 'S'.repeat(5000)
        });

        expect(sanitized.error_class).toHaveLength(100);
        expect(sanitized.message).toHaveLength(1000);
        expect(sanitized.stack).toHaveLength(4000);
    });
    test('fingerprints ignore line numbers and digits but not the error class', () => {
        const stackAt = (line) =>
            `Error: x\n    at charge (/srv/app/payments.js:${line}:9)\n    at next (/srv/app/other.js:1:1)`;

        const a = tracing.fingerprintError({
            error_class: 'TypeError',
            message: 'order 12 failed',
            stack: stackAt(10)
        });
        const b = tracing.fingerprintError({
            error_class: 'TypeError',
            message: 'order 9981 failed',
            stack: stackAt(42)
        });
        const c = tracing.fingerprintError({
            error_class: 'RangeError',
            message: 'order 12 failed',
            stack: stackAt(10)
        });

        expect(a).toBe(b);
        expect(a).not.toBe(c);

        // No stack: falls back to the digit-normalised message.
        expect(
            tracing.fingerprintError({ error_class: 'E', message: 'user 5 not found', stack: '' })
        ).toBe(
            tracing.fingerprintError({ error_class: 'E', message: 'user 77 not found', stack: '' })
        );
    });

    test('prepareDetails returns null when there is nothing to store', () => {
        expect(tracing.prepareDetails(baseTrace())).toBeNull();
        expect(tracing.prepareDetails(baseTrace({ trace_id: TRACE_A }))).toBeNull();
        expect(tracing.prepareDetails(tracedBody({ trace_id: 'bad' }))).toBeNull();
    });
});

// ---------- ingestion + trace detail ----------

describe('trace ingestion and detail', () => {
    test('stores trace ids and spans, and serves a waterfall-ready detail', async () => {
        const res = await sendTrace(tracedBody());

        expect(res.status).toBe(201);
        expect(res.body.trace_id).toBe(TRACE_A);
        expect(res.body.span_id).toBe(ROOT);

        const detail = await getDetail(TRACE_A);

        expect(detail.status).toBe(200);
        expect(detail.body.has_spans).toBe(true);
        expect(detail.body.trace.route).toBe('/orders/:id');
        expect(detail.body.spans.map((s) => s.kind)).toEqual(['http', 'db', 'outbound']);
        expect(detail.body.spans[0].start_offset_ms).toBe(0);
        expect(detail.body.spans[2].attributes).toEqual({ 'http.status_code': 200 });
    });

    test('the detail is also reachable by the numeric row id', async () => {
        const row = await pool.query('SELECT id FROM traces WHERE trace_id = $1', [TRACE_A]);

        const detail = await getDetail(row.rows[0].id);

        expect(detail.status).toBe(200);
        expect(detail.body.trace_id).toBe(TRACE_A);
        expect(detail.body.spans).toHaveLength(3);
    });

    test('retried delivery does not duplicate spans', async () => {
        await sendTrace(tracedBody());

        const count = await pool.query(
            'SELECT COUNT(*)::int AS n FROM spans WHERE host_id = $1 AND trace_id = $2',
            [host.id, TRACE_A]
        );

        expect(count.rows[0].n).toBe(3);
    });

    test('requests without tracing data still work and show an empty waterfall', async () => {
        const res = await sendTrace(baseTrace({ route: '/legacy' }));

        expect(res.status).toBe(201);
        expect(res.body.trace_id).toBeNull();

        const detail = await getDetail(res.body.id);

        expect(detail.status).toBe(200);
        expect(detail.body.has_spans).toBe(false);
        expect(detail.body.trace.route).toBe('/legacy');
    });

    test('malformed tracing fields never fail request ingestion', async () => {
        const res = await sendTrace(
            baseTrace({
                route: '/messy',
                trace_id: 'not-a-trace-id',
                spans: 'oops',
                error: 42
            })
        );

        expect(res.status).toBe(201);
        expect(res.body.trace_id).toBeNull();

        const withBadSpans = await sendTrace(
            tracedBody({
                trace_id: TRACE_B,
                spans: [{ nonsense: true }, 7, { kind: 'db' }]
            })
        );

        expect(withBadSpans.status).toBe(201);
        expect(withBadSpans.body.trace_id).toBe(TRACE_B);
    });

    test('validates host_id, ids and unknown traces', async () => {
        expect((await getDetail(TRACE_A, null)).status).toBe(400);
        expect((await getDetail(TRACE_A, 'abc')).status).toBe(400);
        expect((await getDetail(TRACE_A, '0')).status).toBe(400);
        expect((await getDetail(TRACE_A, '01')).status).toBe(400);
        expect((await getDetail(TRACE_A, '2147483648')).status).toBe(400);
        expect((await getDetail(TRACE_A, '2147483647')).status).toBe(404);
        expect((await getDetail('f'.repeat(32))).status).toBe(404);
        expect((await getDetail('99999999')).status).toBe(404);
    });

    test('does not shadow /traces/summary', async () => {
        const res = await request(app)
            .get('/api/apm/traces/summary')
            .query({ host_id: host.id })
            .set(authHeader(owner.token));

        expect(res.status).toBe(200);
        expect(Array.isArray(res.body)).toBe(true);
    });

    test('another user cannot read this host\'s traces or errors', async () => {
        expect((await getDetail(TRACE_A, host.id, other)).status).toBe(404);
        expect((await getErrors({}, other)).status).toBe(404);
    });

    test('a host cannot attach spans to another host\'s trace id', async () => {
        const otherHost = await registerHost(other, 'other-host');

        const res = await sendTrace(
            tracedBody({
                trace_id: TRACE_A,
                span_id: 'a1a1a1a1a1a1a1a1',
                spans: [
                    {
                        span_id: 'a1a1a1a1a1a1a1a1',
                        parent_id: null,
                        kind: 'http',
                        name: 'GET /evil',
                        duration_ms: 1,
                        start_offset_ms: 0,
                        status: 'ok'
                    }
                ]
            }),
            otherHost.apiKey
        );

        expect(res.status).toBe(201);

        // The owner's view of that trace id is unchanged.
        const detail = await getDetail(TRACE_A);
        expect(detail.body.spans).toHaveLength(3);
        expect(detail.body.spans.some((s) => s.name === 'GET /evil')).toBe(false);
    });
});

// ---------- grouped errors ----------

describe('grouped errors', () => {
    const errorTraceId = (n) => n.toString(16).padStart(32, 'e');

    const errorTrace = (n, errorClass, message, line = 10) =>
        tracedBody({
            trace_id: errorTraceId(n),
            span_id: ROOT,
            status_code: 500,
            spans: [],
            error: {
                class: errorClass,
                message,
                stack: `${errorClass}: ${message}\n    at charge (/srv/app/payments.js:${line}:9)`
            }
        });

    test('groups repeats of the same exception with count, first and last seen', async () => {
        await sendTrace(errorTrace(1, 'TypeError', 'order 1 failed', 10));
        await sendTrace(errorTrace(2, 'TypeError', 'order 2 failed', 11));
        await sendTrace(errorTrace(3, 'TypeError', 'order 3 failed', 12));
        await sendTrace(errorTrace(4, 'RangeError', 'out of range', 5));

        const res = await getErrors({ range: '1h' });

        expect(res.status).toBe(200);
        expect(res.body).toHaveLength(2);

        const typeErrors = res.body.find((g) => g.error_class === 'TypeError');

        expect(typeErrors.count).toBe(3);
        expect(new Date(typeErrors.first_seen).getTime()).toBeLessThanOrEqual(
            new Date(typeErrors.last_seen).getTime()
        );
        expect(typeErrors.message).toMatch(/order \d failed/);
        expect(typeErrors.stack).toMatch(/payments\.js/);
        expect(typeErrors.last_trace_id).toMatch(/^[0-9a-f]{32}$/);
    });

    test('exceptions appear in that trace\'s detail', async () => {
        const detail = await getDetail(errorTraceId(4));

        expect(detail.status).toBe(200);
        expect(detail.body.errors[0].error_class).toBe('RangeError');
    });

    test('validates range and limit', async () => {
        expect((await getErrors({ range: '3d' })).status).toBe(400);
        expect((await getErrors({ limit: '0' })).status).toBe(400);
        expect((await getErrors({ limit: '500' })).status).toBe(400);
        expect((await getErrors({ range: '7d', limit: '1' })).body).toHaveLength(1);
    });

    test('first_seen looks beyond the selected range', async () => {
        await pool.query(
            `UPDATE trace_errors SET timestamp = NOW() - INTERVAL '3 days'
              WHERE host_id = $1 AND error_class = 'TypeError'
                AND id = (SELECT MIN(id) FROM trace_errors
                           WHERE host_id = $1 AND error_class = 'TypeError')`,
            [host.id]
        );

        const res = await getErrors({ range: '1h' });
        const group = res.body.find((g) => g.error_class === 'TypeError');

        expect(group.count).toBe(2);
        expect(Date.now() - new Date(group.first_seen).getTime()).toBeGreaterThan(
            2 * 24 * 3600 * 1000
        );
    });
});

// ---------- retention ----------

describe('retention', () => {
    test('cleanupTracingData removes only rows older than the window', async () => {
        await pool.query(
            `UPDATE spans SET timestamp = NOW() - INTERVAL '10 days'
              WHERE host_id = $1 AND span_id = $2`,
            [host.id, CHILD_DB]
        );
        await pool.query(
            `UPDATE trace_errors SET timestamp = NOW() - INTERVAL '10 days'
              WHERE host_id = $1 AND error_class = 'RangeError'`,
            [host.id]
        );

        const summary = await tracing.cleanupTracingData(7);

        expect(summary.spans).toBeGreaterThanOrEqual(1);
        expect(summary.errors).toBe(1);

        const left = await pool.query(
            'SELECT COUNT(*)::int AS n FROM spans WHERE host_id = $1 AND span_id = $2',
            [host.id, CHILD_DB]
        );
        expect(left.rows[0].n).toBe(0);
    });

    test('TRACE_RETENTION_DAYS is validated with a default of 7', () => {
        const original = process.env.TRACE_RETENTION_DAYS;

        process.env.TRACE_RETENTION_DAYS = '30';
        expect(tracing.getRetentionDays()).toBe(30);

        process.env.TRACE_RETENTION_DAYS = '-4';
        expect(tracing.getRetentionDays()).toBe(7);

        process.env.TRACE_RETENTION_DAYS = 'abc';
        expect(tracing.getRetentionDays()).toBe(7);

        if (original === undefined) delete process.env.TRACE_RETENTION_DAYS;
        else process.env.TRACE_RETENTION_DAYS = original;
    });
});
