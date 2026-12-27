const pool = require('../config/db');
const { cleanString, cleanValue } = require('../utils/logRedaction');
const { truncate } = require('../utils/logSanitize');
const { retentionDays } = require('./logRetention.service');
const { notifyLogs } = require('./websocket.service');

const MAX_BATCH = 500;
const MAX_MESSAGE = 8000;
const MAX_LABEL = 100;
const MAX_ATTRIBUTES_BYTES = 8192;
const MAX_FUTURE_MS = 5 * 60 * 1000;

const LEVELS = {
    TRACE: 'DEBUG', DEBUG: 'DEBUG', INFO: 'INFO', WARN: 'WARN',
    WARNING: 'WARN', ERROR: 'ERROR', FATAL: 'ERROR'
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TRACE_ID = /^[0-9a-f]{32}$/i;

const isObject = (value) =>
    value !== null && typeof value === 'object' && !Array.isArray(value);

function label(value, fallback) {
    if (typeof value !== 'string' || !value.trim()) return fallback;

    return truncate(cleanString(value.trim().slice(0, 500)), MAX_LABEL);
}

function attributesOf(value) {
    if (value === undefined || value === null) return null;

    const json = JSON.stringify(cleanValue(value));
    const bytes = Buffer.byteLength(json);

    return bytes > MAX_ATTRIBUTES_BYTES
        ? JSON.stringify({ truncated: true, original_bytes: bytes })
        : json;
}

// Returns { row } or { error }. Host and user are never read from the event.
function normalizeEvent(event, { now, oldest }) {
    if (!isObject(event)) return { error: 'event must be an object' };

    if (typeof event.message !== 'string' || !event.message.trim()) {
        return { error: 'message is required' };
    }

    const rawLevel = event.level === undefined ? 'INFO' : String(event.level).toUpperCase();

    if (!Object.hasOwn(LEVELS, rawLevel)) return { error: 'level is not valid' };

    let time = now;

    if (event.timestamp !== undefined && event.timestamp !== null) {
        time = typeof event.timestamp === 'string' || typeof event.timestamp === 'number'
            ? new Date(event.timestamp).getTime()
            : NaN;

        if (Number.isNaN(time)) return { error: 'timestamp is not valid' };
        if (time < oldest) return { error: 'timestamp is older than the retention period' };
        // A host with a fast clock must not pin its logs to the top.
        if (time > now + MAX_FUTURE_MS) time = now;
    }

    if (event.attributes !== undefined && event.attributes !== null && !isObject(event.attributes)) {
        return { error: 'attributes must be an object' };
    }

    if (event.trace_id && !(typeof event.trace_id === 'string' && TRACE_ID.test(event.trace_id))) {
        return { error: 'trace_id must be 32 hex characters' };
    }

    if (event.event_id && !(typeof event.event_id === 'string' && UUID.test(event.event_id))) {
        return { error: 'event_id must be a UUID' };
    }

    return {
        row: {
            event_id: event.event_id || null,
            level: LEVELS[rawLevel],
            service: label(event.service, null),
            source: label(event.source, 'agent'),
            message: truncate(cleanString(event.message.slice(0, MAX_MESSAGE * 2)), MAX_MESSAGE),
            created_at: new Date(time).toISOString(),
            attributes: attributesOf(event.attributes),
            trace_id: event.trace_id ? event.trace_id.toLowerCase() : null
        }
    };
}

async function ingestLogs(hostId, events) {
    const now = Date.now();
    const days = retentionDays();
    const oldest = days === 0 ? -Infinity : now - days * 24 * 60 * 60 * 1000;
    const rows = [];
    const errors = [];

    events.forEach((event, index) => {
        const { row, error } = normalizeEvent(event, { now, oldest });

        if (row) rows.push(row);
        else errors.push({ index, error });
    });

    let inserted = 0;

    if (rows.length > 0) {
        // One statement for the whole batch. A resent event_id is ignored.
        const result = await pool.query(
            `INSERT INTO logs (
                 host_id, user_id, event_id, level, service, source,
                 message, created_at, attributes, trace_id
             )
             SELECT h.id, h.user_id, e.event_id, e.level,
                    COALESCE(e.service, LEFT(h.name, 100)), e.source,
                    e.message, e.created_at, e.attributes::jsonb, e.trace_id
             FROM hosts h,
                  jsonb_to_recordset($2::jsonb) AS e(
                      event_id uuid, level text, service text, source text,
                      message text, created_at timestamptz,
                      attributes text, trace_id text
                  )
             WHERE h.id = $1
             ON CONFLICT (host_id, event_id) DO NOTHING
             RETURNING user_id`,
            [hostId, JSON.stringify(rows)]
        );

        inserted = result.rowCount;
        if (inserted > 0) notifyLogs(result.rows[0].user_id);
    }

    return {
        accepted: inserted,
        duplicates: rows.length - inserted,
        rejected: errors.length,
        errors: errors.slice(0, 10)
    };
}

module.exports = { MAX_BATCH, ingestLogs, normalizeEvent };
