const crypto = require('crypto');
const pool = require('../config/db');
const { cleanString, cleanValue } = require('../utils/logRedaction');

// ---------- limits ----------

const MAX_SPANS_PER_TRACE = 50;
const MAX_ATTRIBUTES_JSON = 1000;
const MAX_INT = 2147483647;
const INSERT_CHUNK = 500;
const SPAN_KINDS = new Set(['http', 'db', 'outbound', 'custom']);
const SPAN_STATUSES = new Set(['ok', 'error']);

const TRACE_ID_RE = /^[0-9a-f]{32}$/;
const SPAN_ID_RE = /^[0-9a-f]{16}$/;

const ERROR_RANGES = {
    '1h': '1 hour',
    '6h': '6 hours',
    '24h': '24 hours',
    '7d': '7 days'
};

const DEFAULT_RETENTION_DAYS = 7;

// ---------- validation helpers ----------

function cleanText(value, max) {
    if (typeof value !== 'string') return '';
    // eslint-disable-next-line no-control-regex
    return value.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ').trim().slice(0, max);
}

function cleanId(value, pattern) {
    if (typeof value !== 'string') return null;
    const id = value.trim().toLowerCase();
    if (!pattern.test(id) || /^0+$/.test(id)) return null;
    return id;
}

function cleanDuration(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return null;
    return Math.min(Math.round(n), MAX_INT);
}

/**
 * Trace context fields of one trace item. Invalid values become null rather
 * than rejecting the whole request, so older agents and bad ids never
 * break plain request ingestion.
 */
function extractTraceFields(item) {
    const traceId = cleanId(item?.trace_id, TRACE_ID_RE);

    if (!traceId) {
        return { trace_id: null, span_id: null, parent_span_id: null };
    }

    return {
        trace_id: traceId,
        span_id: cleanId(item.span_id, SPAN_ID_RE),
        parent_span_id: cleanId(item.parent_span_id, SPAN_ID_RE)
    };
}

function sanitizeSpans(rawSpans) {
    if (!Array.isArray(rawSpans)) return [];

    const seen = new Set();
    const spans = [];

    for (const raw of rawSpans) {
        if (spans.length >= MAX_SPANS_PER_TRACE) break;
        if (!raw || typeof raw !== 'object') continue;

        const spanId = cleanId(raw.span_id, SPAN_ID_RE);
        const kind = typeof raw.kind === 'string' ? raw.kind : '';
        const duration = cleanDuration(raw.duration_ms);
        const offset = cleanDuration(raw.start_offset_ms);
        const name = cleanText(raw.name, 200);

        if (!spanId || seen.has(spanId)) continue;
        if (!SPAN_KINDS.has(kind) || duration === null || offset === null || !name) continue;

        seen.add(spanId);

        let attributes = null;
        if (raw.attributes && typeof raw.attributes === 'object' && !Array.isArray(raw.attributes)) {
            const json = JSON.stringify(cleanValue(raw.attributes));
            if (json.length <= MAX_ATTRIBUTES_JSON) attributes = json;
        }

        spans.push({
            span_id: spanId,
            parent_id: cleanId(raw.parent_id, SPAN_ID_RE),
            kind,
            name,
            duration_ms: duration,
            start_offset_ms: offset,
            status: SPAN_STATUSES.has(raw.status) ? raw.status : 'ok',
            attributes
        });
    }

    return spans;
}

function sanitizeError(raw) {
    if (!raw || typeof raw !== 'object') return null;

    const errorClass = cleanString(cleanText(raw.class, 100));
    if (!errorClass) return null;

    return {
        error_class: errorClass,
        message: cleanString(cleanText(raw.message, 1000)),
        stack: cleanString(cleanText(raw.stack, 4000))
    };
}

/**
 * Groups the "same" exception together: class + the top stack frame
 * (function and file name, without line numbers), or a digit-stripped
 * message when there is no stack.
 */
function fingerprintError({ error_class: errorClass, message, stack }) {
    const frame = String(stack || '')
        .split('\n')
        .map((line) => line.trim())
        .find((line) => line.startsWith('at '));

    let signature;

    if (frame) {
        const withParens = /^at\s+(.*?)\s+\((.*)\)$/.exec(frame);
        const fn = withParens ? withParens[1] : 'anonymous';
        const location = (withParens ? withParens[2] : frame.slice(3))
            .replace(/:\d+(:\d+)?$/, '')
            .split(/[\\/]/)
            .pop();
        signature = `${fn} (${location})`;
    } else {
        signature = String(message || '').replace(/[0-9a-f-]{8,}|\d+/gi, 'N');
    }

    return crypto
        .createHash('sha1')
        .update(`${errorClass}\n${signature}`)
        .digest('hex');
}

/**
 * Validates the tracing part of one ingested trace item. Returns null when
 * there is nothing to store (no trace id, or neither spans nor an error).
 */
function prepareDetails(item) {
    const { trace_id: traceId } = extractTraceFields(item);

    if (!traceId) return null;

    const spans = sanitizeSpans(item.spans);
    const error = sanitizeError(item.error);

    if (spans.length === 0 && !error) return null;

    return {
        traceId,
        spans,
        error,
        method: cleanText(item.method, 10).toUpperCase() || null,
        route: cleanText(item.route, 255) || null
    };
}

// ---------- writes ----------

function multiRowInsert(table, columns, rows, suffix = '') {
    const values = [];
    const placeholders = rows.map((row, rowIndex) => {
        const base = rowIndex * columns.length;
        values.push(...row);
        return `(${columns.map((_, i) => `$${base + i + 1}`).join(', ')})`;
    });

    return {
        text: `INSERT INTO ${table} (${columns.join(', ')}) VALUES ${placeholders.join(', ')} ${suffix}`,
        values
    };
}

/**
 * Stores spans and exceptions for already-validated details
 * (see prepareDetails). Safe to call with an empty list.
 */
async function saveDetails(hostId, detailsList, db = pool) {
    const spanRows = [];
    const errorRows = [];

    for (const details of detailsList) {
        if (!details) continue;

        for (const s of details.spans) {
            spanRows.push([
                hostId,
                details.traceId,
                s.span_id,
                s.parent_id,
                s.kind,
                s.name,
                s.duration_ms,
                s.start_offset_ms,
                s.status,
                s.attributes
            ]);
        }

        if (details.error) {
            errorRows.push([
                hostId,
                details.traceId,
                fingerprintError(details.error),
                details.error.error_class,
                details.error.message,
                details.error.stack,
                details.method,
                details.route
            ]);
        }
    }

    for (let i = 0; i < spanRows.length; i += INSERT_CHUNK) {
        const { text, values } = multiRowInsert(
            'spans',
            [
                'host_id', 'trace_id', 'span_id', 'parent_id', 'kind', 'name',
                'duration_ms', 'start_offset_ms', 'status', 'attributes'
            ],
            spanRows.slice(i, i + INSERT_CHUNK),
            'ON CONFLICT (host_id, trace_id, span_id) DO NOTHING'
        );
        await db.query(text, values);
    }

    for (let i = 0; i < errorRows.length; i += INSERT_CHUNK) {
        const { text, values } = multiRowInsert(
            'trace_errors',
            [
                'host_id', 'trace_id', 'fingerprint', 'error_class',
                'message', 'stack', 'method', 'route'
            ],
            errorRows.slice(i, i + INSERT_CHUNK)
        );
        await db.query(text, values);
    }

    return { spans: spanRows.length, errors: errorRows.length };
}

// ---------- reads ----------

const TRACE_COLUMNS = `id, host_id, method, route, status_code, duration_ms,
                       timestamp, trace_id, span_id, parent_span_id`;

/**
 * `ref` is either a 32-hex trace id or a numeric traces.id (so the page
 * works from any Recent Requests row, even ones recorded before tracing).
 */
async function fetchTraceDetail(hostId, ref) {
    let trace = null;

    if (TRACE_ID_RE.test(ref)) {
        const result = await pool.query(
            `SELECT ${TRACE_COLUMNS}
               FROM traces
              WHERE host_id = $1 AND trace_id = $2
              ORDER BY timestamp ASC
              LIMIT 1`,
            [hostId, ref]
        );
        trace = result.rows[0] || null;
    } else if (/^\d{1,10}$/.test(ref) && Number(ref) <= MAX_INT) {
        const result = await pool.query(
            `SELECT ${TRACE_COLUMNS}
               FROM traces
              WHERE host_id = $1 AND id = $2`,
            [hostId, Number(ref)]
        );
        trace = result.rows[0] || null;
    } else {
        return null;
    }

    const traceId = trace ? trace.trace_id : (TRACE_ID_RE.test(ref) ? ref : null);

    let spans = [];
    let errors = [];

    if (traceId) {
        const [spanResult, errorResult] = await Promise.all([
            pool.query(
                `SELECT span_id, parent_id, kind, name, duration_ms,
                        start_offset_ms, status, attributes
                   FROM spans
                  WHERE host_id = $1 AND trace_id = $2
                  ORDER BY start_offset_ms ASC, id ASC`,
                [hostId, traceId]
            ),
            pool.query(
                `SELECT error_class, message, stack, method, route, timestamp
                   FROM trace_errors
                  WHERE host_id = $1 AND trace_id = $2
                  ORDER BY timestamp ASC`,
                [hostId, traceId]
            )
        ]);

        spans = spanResult.rows;
        errors = errorResult.rows;
    }

    if (!trace && spans.length === 0 && errors.length === 0) return null;

    return {
        trace_id: traceId,
        trace,
        spans,
        errors,
        has_spans: spans.length > 0
    };
}

function isValidErrorRange(range) {
    return Object.prototype.hasOwnProperty.call(ERROR_RANGES, range);
}

async function fetchErrorGroups(hostId, { range = '24h', limit = 50 } = {}) {
    const interval = ERROR_RANGES[range];

    const result = await pool.query(
        `WITH grouped AS (
             SELECT fingerprint,
                    error_class,
                    COUNT(*)::int AS count,
                    MAX(timestamp) AS last_seen,
                    (ARRAY_AGG(message   ORDER BY timestamp DESC))[1] AS message,
                    (ARRAY_AGG(stack     ORDER BY timestamp DESC))[1] AS stack,
                    (ARRAY_AGG(method    ORDER BY timestamp DESC))[1] AS method,
                    (ARRAY_AGG(route     ORDER BY timestamp DESC))[1] AS route,
                    (ARRAY_AGG(trace_id  ORDER BY timestamp DESC))[1] AS last_trace_id
               FROM trace_errors
              WHERE host_id = $1
                AND timestamp >= NOW() - $2::interval
              GROUP BY fingerprint, error_class
         )
         SELECT g.*,
                (SELECT MIN(e.timestamp)
                   FROM trace_errors e
                  WHERE e.host_id = $1 AND e.fingerprint = g.fingerprint) AS first_seen
           FROM grouped g
          ORDER BY g.last_seen DESC
          LIMIT $3`,
        [hostId, interval, limit]
    );

    return result.rows;
}

// ---------- retention ----------

function getRetentionDays() {
    const configured = Number(process.env.TRACE_RETENTION_DAYS);

    return Number.isInteger(configured) && configured >= 1 && configured <= 365
        ? configured
        : DEFAULT_RETENTION_DAYS;
}

async function cleanupTracingData(days = getRetentionDays()) {
    const [spans, errors] = await Promise.all([
        pool.query(
            `DELETE FROM spans WHERE timestamp < NOW() - make_interval(days => $1)`,
            [days]
        ),
        pool.query(
            `DELETE FROM trace_errors WHERE timestamp < NOW() - make_interval(days => $1)`,
            [days]
        )
    ]);

    return { spans: spans.rowCount, errors: errors.rowCount, days };
}

module.exports = {
    MAX_SPANS_PER_TRACE,
    TRACE_ID_RE,
    ERROR_RANGES,
    extractTraceFields,
    sanitizeSpans,
    sanitizeError,
    fingerprintError,
    prepareDetails,
    saveDetails,
    fetchTraceDetail,
    isValidErrorRange,
    fetchErrorGroups,
    getRetentionDays,
    cleanupTracingData
};
