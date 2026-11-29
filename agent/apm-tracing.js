const { AsyncLocalStorage } = require('node:async_hooks');
const crypto = require('node:crypto');

/**
 * PulseIQ APM tracing core.
 *
 * - One trace context per incoming request, held in AsyncLocalStorage.
 * - Honors / propagates the W3C `traceparent` header.
 * - Spans: the request itself (kind "http"), outbound HTTP/fetch calls
 *   ("outbound"), database queries ("db") and custom spans ("custom").
 * - Tail-based sampling: span detail is kept for errors and slow requests,
 *   and for a random sample of everything else. Trace rows (for metrics)
 *   are never dropped by this module.
 *
 * All state is bounded: at most MAX_SPANS_PER_TRACE spans per request.
 */

const MAX_SPANS_PER_TRACE = 50;
const MAX_NAME_LENGTH = 200;
const MAX_STACK_CHARS = 4000;
const MAX_STACK_LINES = 20;
const MAX_MESSAGE_CHARS = 1000;

const storage = new AsyncLocalStorage();

const TRACEPARENT_RE = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

const options = {
    sampleRate: 0.1,
    slowMs: 1000,
    ignoredHosts: new Set()
};

// ---------- ids / W3C trace context ----------

function randomHex(bytes) {
    // The all-zero id is invalid in W3C trace context; practically unreachable.
    let hex;
    do {
        hex = crypto.randomBytes(bytes).toString('hex');
    } while (/^0+$/.test(hex));
    return hex;
}

const newTraceId = () => randomHex(16);
const newSpanId = () => randomHex(8);

function parseTraceparent(header) {
    if (typeof header !== 'string') return null;

    const match = TRACEPARENT_RE.exec(header.trim().toLowerCase());
    if (!match) return null;

    const [, version, traceId, parentId, flags] = match;

    if (version === 'ff') return null;
    if (/^0+$/.test(traceId) || /^0+$/.test(parentId)) return null;

    return {
        traceId,
        parentId,
        sampled: (parseInt(flags, 16) & 1) === 1
    };
}

const formatTraceparent = (traceId, spanId, sampled) =>
    `00-${traceId}-${spanId}-${sampled ? '01' : '00'}`;

// ---------- configuration ----------

function configure(next = {}) {
    if (next.sampleRate !== undefined) {
        const rate = Number(next.sampleRate);
        if (Number.isFinite(rate)) {
            options.sampleRate = Math.min(1, Math.max(0, rate));
        }
    }

    if (next.slowMs !== undefined) {
        const slow = Number(next.slowMs);
        if (Number.isFinite(slow) && slow >= 0) options.slowMs = slow;
    }

    if (next.ignoreUrl) {
        // Never trace the agent's own calls to the PulseIQ backend.
        try {
            options.ignoredHosts.add(new URL(next.ignoreUrl).host.toLowerCase());
        } catch {
            /* ignore malformed url */
        }
    }
}

function envNumber(name) {
    const raw = process.env[name];
    if (raw === undefined || raw === '') return undefined;
    const n = Number(raw);
    return Number.isFinite(n) ? n : undefined;
}

// ---------- request context ----------

function hrNowMs() {
    return Number(process.hrtime.bigint()) / 1e6;
}

/**
 * Starts the trace context for one incoming request.
 * `incoming` is the traceparent header value (or undefined).
 */
function startRequest(incoming) {
    const parent = parseTraceparent(incoming);
    const headSampled = parent
        ? parent.sampled
        : Math.random() < options.sampleRate;

    const trace = {
        traceId: parent ? parent.traceId : newTraceId(),
        rootSpanId: newSpanId(),
        parentSpanId: parent ? parent.parentId : null,
        headSampled,
        startMs: hrNowMs(),
        spans: [],
        droppedSpans: 0,
        error: null
    };

    return { trace, spanId: trace.rootSpanId };
}

const currentStore = () => storage.getStore();

function runWithContext(store, fn) {
    return storage.run(store, fn);
}

// ---------- spans ----------

function sanitizeName(name) {
    const text = String(name ?? '').replace(/[\x00-\x1F\x7F]/g, ' ').trim();
    return (text || 'unnamed').slice(0, MAX_NAME_LENGTH);
}

/**
 * Begins a child span of the current context. Returns a handle with
 * `end(err?)`, or a no-op handle when there is no active request.
 */
function beginSpan(kind, name, attributes) {
    const store = storage.getStore();

    if (!store) return { end() {}, store: null };

    const { trace } = store;
    const spanId = newSpanId();
    const parentId = store.spanId;
    const startMs = hrNowMs();
    let ended = false;

    return {
        spanId,
        store: { trace, spanId },
        end(err, extraAttributes) {
            if (ended) return;
            ended = true;

            if (err) captureError(err, { trace });

            if (trace.spans.length >= MAX_SPANS_PER_TRACE) {
                trace.droppedSpans += 1;
                return;
            }

            const span = {
                span_id: spanId,
                parent_id: parentId,
                kind,
                name: sanitizeName(name),
                duration_ms: Math.max(0, Math.round(hrNowMs() - startMs)),
                start_offset_ms: Math.max(0, Math.round(startMs - trace.startMs)),
                status: err ? 'error' : 'ok'
            };

            const attrs = { ...(attributes || {}), ...(extraAttributes || {}) };
            if (Object.keys(attrs).length) span.attributes = attrs;

            trace.spans.push(span);
        }
    };
}

/**
 * Manual span helper for custom code:
 *   const rows = await span('load-report', async () => loadReport(id));
 * Works with sync and async functions. Errors are recorded and re-thrown.
 */
function span(name, fn, spanOptions = {}) {
    if (typeof fn !== 'function') {
        throw new TypeError('span(name, fn): fn must be a function');
    }

    const handle = beginSpan(spanOptions.kind || 'custom', name, spanOptions.attributes);

    if (!handle.store) return fn();

    return storage.run(handle.store, () => {
        let result;

        try {
            result = fn();
        } catch (err) {
            handle.end(err);
            throw err;
        }

        if (result && typeof result.then === 'function') {
            return result.then(
                (value) => {
                    handle.end();
                    return value;
                },
                (err) => {
                    handle.end(err);
                    throw err;
                }
            );
        }

        handle.end();
        return result;
    });
}

// ---------- error capture ----------

function normalizeError(err) {
    if (err instanceof Error) {
        const stackLines = String(err.stack || '')
            .split('\n')
            .slice(0, MAX_STACK_LINES)
            .join('\n');

        return {
            class: String(err.name || err.constructor?.name || 'Error').slice(0, 100),
            message: String(err.message ?? '').slice(0, MAX_MESSAGE_CHARS),
            stack: stackLines.slice(0, MAX_STACK_CHARS)
        };
    }

    return {
        class: 'NonErrorThrown',
        message: String(err).slice(0, MAX_MESSAGE_CHARS),
        stack: ''
    };
}

/**
 * Records an exception on the current request's trace (first one wins).
 * Also usable manually: pulseiqApm.captureError(err).
 */
function captureError(err, context) {
    const trace = context?.trace || storage.getStore()?.trace;

    if (!trace || trace.error) return;

    trace.error = normalizeError(err);
}

// ---------- finishing a request ----------

/**
 * Called when the response finished or the connection closed.
 * Returns the fields to merge into the trace payload sent to PulseIQ.
 */
function finishRequest(store, { name, statusCode, durationMs, aborted = false }) {
    const { trace } = store;
    const isError = Boolean(trace.error) || statusCode >= 500 || aborted;
    const hasSpanError = trace.spans.some((s) => s.status === 'error');
    const isSlow = durationMs >= options.slowMs;

    const fields = {
        trace_id: trace.traceId,
        span_id: trace.rootSpanId
    };

    if (trace.parentSpanId) fields.parent_span_id = trace.parentSpanId;

    if (trace.error) fields.error = trace.error;

    const keepDetail =
        trace.headSampled || isError || hasSpanError || isSlow;

    if (keepDetail) {
        fields.spans = [
            {
                span_id: trace.rootSpanId,
                parent_id: trace.parentSpanId,
                kind: 'http',
                name: sanitizeName(name),
                duration_ms: Math.max(0, Math.round(durationMs)),
                start_offset_ms: 0,
                status: isError ? 'error' : 'ok',
                attributes: { 'http.status_code': statusCode }
            },
            ...trace.spans
        ];

        if (trace.droppedSpans) fields.dropped_spans = trace.droppedSpans;
    }

    return fields;
}

// ---------- auto-instrumentation ----------

let httpInstrumented = false;
let fetchInstrumented = false;
let pgInstrumented = false;

function isIgnoredHost(host) {
    return options.ignoredHosts.has(String(host || '').toLowerCase());
}

function outboundTarget(clientRequest) {
    // Node sets the Host header (including a non-default port) when the
    // request is created, so it is the most reliable "host:port" we have.
    const host = String(
        clientRequest.getHeader?.('host') || clientRequest.host || 'unknown'
    );
    const path = String(clientRequest.path || '/').split('?')[0];

    return {
        host,
        label: `${clientRequest.method || 'GET'} ${host}${path}`
    };
}

function wrapClientRequest(original) {
    return function patchedRequest(...args) {
        const clientRequest = original.apply(this, args);

        const store = storage.getStore();
        if (!store) return clientRequest;

        const target = outboundTarget(clientRequest);

        if (isIgnoredHost(target.host)) {
            return clientRequest;
        }

        const handle = beginSpan('outbound', target.label);

        try {
            // Propagate the trace to the downstream service.
            if (!clientRequest.getHeader('traceparent')) {
                clientRequest.setHeader(
                    'traceparent',
                    formatTraceparent(store.trace.traceId, handle.spanId, store.trace.headSampled)
                );
            }
        } catch {
            /* headers already sent - skip propagation */
        }

        let finished = false;
        const finish = (err, attrs) => {
            if (finished) return;
            finished = true;
            handle.end(err, attrs);
        };

        clientRequest.once('response', (res) => {
            const code = res.statusCode;
            const done = () =>
                finish(
                    code >= 500 ? new Error(`HTTP ${code} from ${target.host}`) : null,
                    { 'http.status_code': code }
                );
            res.once('end', done);
            res.once('close', done);
        });
        clientRequest.once('error', (err) => finish(err));
        clientRequest.once('close', () => finish(null));

        return clientRequest;
    };
}

function instrumentHttp() {
    if (httpInstrumented) return;
    httpInstrumented = true;

    for (const name of ['http', 'https']) {
        const mod = require(name);
        const originalRequest = mod.request;
        const patchedRequest = wrapClientRequest(originalRequest);

        mod.request = patchedRequest;
        mod.get = function patchedGet(...args) {
            const req = patchedRequest.apply(this, args);
            req.end();
            return req;
        };
    }
}

function instrumentFetch() {
    if (fetchInstrumented || typeof globalThis.fetch !== 'function') return;
    fetchInstrumented = true;

    const originalFetch = globalThis.fetch;

    globalThis.fetch = function patchedFetch(input, init) {
        const store = storage.getStore();
        if (!store) return originalFetch.call(this, input, init);

        let method = 'GET';
        let url;

        try {
            const raw = typeof input === 'string' || input instanceof URL
                ? String(input)
                : input.url;
            url = new URL(raw);
            method = String(init?.method || input?.method || 'GET').toUpperCase();
        } catch {
            return originalFetch.call(this, input, init);
        }

        if (isIgnoredHost(url.host)) {
            return originalFetch.call(this, input, init);
        }

        const handle = beginSpan('outbound', `${method} ${url.host}${url.pathname}`);

        const headers = new Headers(init?.headers || (typeof input === 'object' ? input.headers : undefined));
        if (!headers.has('traceparent')) {
            headers.set(
                'traceparent',
                formatTraceparent(store.trace.traceId, handle.spanId, store.trace.headSampled)
            );
        }

        return originalFetch.call(this, input, { ...(init || {}), headers }).then(
            (res) => {
                handle.end(
                    res.status >= 500 ? new Error(`HTTP ${res.status} from ${url.host}`) : null,
                    { 'http.status_code': res.status }
                );
                return res;
            },
            (err) => {
                handle.end(err);
                throw err;
            }
        );
    };
}

// Reduces a SQL statement to a safe, low-cardinality label: literals are
// stripped so parameter values / secrets never leave the process.
function summarizeSql(text) {
    const sql = String(text ?? '')
        .replace(/'(?:[^']|'')*'/g, '?')
        .replace(/\b\d+(?:\.\d+)?\b/g, '?')
        .replace(/\s+/g, ' ')
        .trim();

    return (sql || 'query').slice(0, 150);
}

/**
 * Optional `pg` wrapper. Pass the `pg` module you use:
 *   pulseiqApm.instrumentPg(require('pg'));
 * Patches Client.prototype.query, which Pool.query also goes through.
 */
function instrumentPg(pg) {
    if (pgInstrumented || !pg?.Client?.prototype?.query) return false;
    pgInstrumented = true;

    const proto = pg.Client.prototype;
    const original = proto.query;

    proto.query = function patchedQuery(...args) {
        const store = storage.getStore();
        if (!store) return original.apply(this, args);

        const first = args[0];
        const text = typeof first === 'string' ? first : first?.text;
        const handle = beginSpan('db', summarizeSql(text));

        const last = args[args.length - 1];

        if (typeof last === 'function') {
            args[args.length - 1] = function wrappedCallback(err, ...rest) {
                handle.end(err || null);
                return last.call(this, err, ...rest);
            };
            return original.apply(this, args);
        }

        let result;

        try {
            result = original.apply(this, args);
        } catch (err) {
            handle.end(err);
            throw err;
        }

        if (result && typeof result.then === 'function') {
            result.then(
                () => handle.end(),
                (err) => handle.end(err)
            );
        } else if (result && typeof result.on === 'function') {
            result.on('end', () => handle.end());
            result.on('error', (err) => handle.end(err));
        } else {
            handle.end();
        }

        return result;
    };

    return true;
}

// For tests: undo module-level patches is intentionally unsupported;
// only reset configuration/ignored hosts.
function resetForTests() {
    options.sampleRate = 0.1;
    options.slowMs = 1000;
    options.ignoredHosts.clear();
}

module.exports = {
    MAX_SPANS_PER_TRACE,
    parseTraceparent,
    formatTraceparent,
    configure,
    envNumber,
    startRequest,
    currentStore,
    runWithContext,
    finishRequest,
    beginSpan,
    span,
    captureError,
    normalizeError,
    summarizeSql,
    instrumentHttp,
    instrumentFetch,
    instrumentPg,
    resetForTests
};
