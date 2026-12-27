const RANGES_MS = {
    '1m': 60 * 1000,
    '5m': 5 * 60 * 1000,
    '15m': 15 * 60 * 1000,
    '1h': 60 * 60 * 1000,
    '6h': 6 * 60 * 60 * 1000,
    '24h': 24 * 60 * 60 * 1000,
    '3d': 3 * 24 * 60 * 60 * 1000,
    '7d': 7 * 24 * 60 * 60 * 1000
};

const LEVELS = ['ERROR', 'WARN', 'INFO', 'DEBUG'];
const DEFAULT_RANGE = '24h';
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;
const MAX_TEXT = 200;
const MAX_ID = 2147483647;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/;
const CURSOR_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

class LogQueryError extends Error {}

function text(query, name) {
    const value = query[name];

    if (value === undefined) return '';

    if (typeof value !== 'string' || value.length > MAX_TEXT || value.includes('\0')) {
        throw new LogQueryError(`${name} must be a single value of at most ${MAX_TEXT} characters`);
    }

    return value.trim();
}

function validCalendarTime(value) {
    if (typeof value !== 'string') return false;

    const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/);
    if (!match) return false;

    const [, year, month, day, hour, minute, second] = match;
    const y = Number(year);
    const m = Number(month);
    const d = Number(day);
    const h = Number(hour);
    const min = Number(minute);
    const sec = second === undefined ? 0 : Number(second);

    if (m < 1 || m > 12 || h > 23 || min > 59 || sec > 59) return false;

    const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

    return d >= 1 && d <= days[m - 1];
}

function time(value, name) {
    const ms = ISO_TIME.test(value) && validCalendarTime(value)
        ? Date.parse(value)
        : NaN;

    if (Number.isNaN(ms)) {
        throw new LogQueryError(`${name} must be a valid ISO 8601 time with a time zone`);
    }

    return new Date(ms).toISOString();
}

function filterFingerprint(filters) {
    return JSON.stringify([
        filters.range,
        filters.from,
        filters.to,
        filters.level,
        filters.service,
        filters.source,
        filters.search,
        filters.limit
    ]);
}

function encodeCursor({ at, id, filters }) {
    return Buffer.from(JSON.stringify([
        at,
        id,
        filters.from,
        filterFingerprint(filters)
    ])).toString('base64url');
}

function decodeCursor(cursor) {
    try {
        const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
        const payload = JSON.parse(decoded);

        if (!Array.isArray(payload) || payload.length !== 4) {
            throw new Error('Invalid cursor payload');
        }

        const [at, id, from, fingerprint] = payload;

        if (
            typeof at === 'string' &&
            CURSOR_TIME.test(at) &&
            validCalendarTime(at) &&
            !Number.isNaN(Date.parse(at)) &&
            Number.isInteger(id) &&
            id > 0 &&
            id <= MAX_ID &&
            typeof from === 'string' &&
            ISO_TIME.test(from) &&
            validCalendarTime(from) &&
            !Number.isNaN(Date.parse(from)) &&
            typeof fingerprint === 'string'
        ) {
            return { at, id, from, fingerprint };
        }
    } catch {
        // Falls through to the error below.
    }

    throw new LogQueryError('cursor is not valid');
}

function parseLogQuery(query = {}, now = Date.now()) {
    const range = text(query, 'range') || DEFAULT_RANGE;

    if (!Object.hasOwn(RANGES_MS, range)) {
        throw new LogQueryError(`range must be one of ${Object.keys(RANGES_MS).join(', ')}`);
    }

    const level = text(query, 'level').toUpperCase();

    if (level && level !== 'ALL' && !LEVELS.includes(level)) {
        throw new LogQueryError(`level must be one of ALL, ${LEVELS.join(', ')}`);
    }

    const rawLimit = text(query, 'limit');

    if (rawLimit && !/^[1-9]\d*$/.test(rawLimit)) {
        throw new LogQueryError('limit must be a positive whole number');
    }

    const from = text(query, 'from');
    const to = text(query, 'to');
    const rawCursor = query.cursor;

    if (rawCursor !== undefined && typeof rawCursor !== 'string') {
        throw new LogQueryError('cursor is not valid');
    }

    const cursor = rawCursor ? decodeCursor(rawCursor) : null;

    const filters = {
        range,
        from: from
            ? time(from, 'from')
            : cursor?.from ?? new Date(now - RANGES_MS[range]).toISOString(),
        to: to ? time(to, 'to') : null,
        level: level === 'ALL' ? '' : level,
        service: text(query, 'service'),
        source: text(query, 'source'),
        search: text(query, 'search'),
        limit: rawLimit ? Math.min(Number(rawLimit), MAX_LIMIT) : DEFAULT_LIMIT
    };

    if (cursor) {
        if (
            filters.from !== cursor.from ||
            filterFingerprint(filters) !== cursor.fingerprint
        ) {
            throw new LogQueryError('cursor does not match the current filters');
        }
    }

    return { ...filters, cursor };
}

module.exports = {
    DEFAULT_LIMIT,
    MAX_LIMIT,
    LogQueryError,
    encodeCursor,
    parseLogQuery
};