// Follows log files and delivers new lines to PulseIQ.
//
// The file itself is the retry queue: a position is saved only after the
// server has accepted the lines before it, so an outage or a restart resumes
// where delivery stopped. Each line gets a stable event_id, so a batch that is
// sent twice is stored once.
//
// Rotation: a renamed file is read to the end before the new one is opened,
// also when the agent was stopped during the rotation (as long as the old file
// stays in the same folder, uncompressed). A truncated file starts over.
// Files are read as UTF-8, one event per line.

const fs = require('fs');
const path = require('path');
const { createHash, randomBytes } = require('crypto');
const { cleanString, cleanValue } = require('./log-redaction');

const CHUNK_BYTES = 256 * 1024;
const MAX_EVENTS = 500;
const MAX_BATCH_BYTES = 700 * 1024;
const MAX_MESSAGE = 8000;
const MAX_ATTRIBUTES_BYTES = 8192;
const HEAD_BYTES = 64;
const DROP_STATUSES = [400, 413, 422];
const MAX_BACKOFF_MS = 60000;

const PINO_LEVELS = { 10: 'DEBUG', 20: 'DEBUG', 30: 'INFO', 40: 'WARN', 50: 'ERROR', 60: 'ERROR' };
const LEVEL_NAMES = {
    TRACE: 'DEBUG', DEBUG: 'DEBUG', INFO: 'INFO', WARN: 'WARN',
    WARNING: 'WARN', ERROR: 'ERROR', FATAL: 'ERROR'
};

// LOG_FILES is a comma-separated list of "path" or "service=path".
function parseLogFiles(value) {
    return String(value || '')
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean)
        .map((entry) => {
            const named = entry.match(/^([\w .-]+)=(.+)$/);
            const file = path.resolve(named ? named[2].trim() : entry);

            return {
                path: file,
                service: named ? named[1].trim() : path.basename(file, path.extname(file))
            };
        });
}

function parseLine(line, service) {
    let data = null;

    if (line.startsWith('{')) {
        try {
            data = JSON.parse(line);
        } catch {
            data = null;
        }
    }

    const event = { service, source: 'file' };

    if (!data || typeof data !== 'object') {
        const found = line.slice(0, 120).match(/\b(TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL)\b/);

        event.level = found ? LEVEL_NAMES[found[1]] : 'INFO';
        event.message = cleanString(line.slice(0, MAX_MESSAGE));

        return event;
    }

    const { msg, message, level, time, timestamp, trace_id: traceId, '@timestamp': at, ...rest } = data;
    const text = msg ?? message;
    const when = timestamp ?? time ?? at;

    event.level = PINO_LEVELS[level] || LEVEL_NAMES[String(level).toUpperCase()] || 'INFO';
    event.message = cleanString(
        (typeof text === 'string' && text.trim() ? text : line).slice(0, MAX_MESSAGE)
    );

    // An unreadable time would get the whole line rejected by the server.
    if ((typeof when === 'string' || typeof when === 'number') && !Number.isNaN(new Date(when).getTime())) {
        event.timestamp = new Date(when).toISOString();
    }

    if (typeof traceId === 'string' && /^[0-9a-f]{32}$/i.test(traceId)) event.trace_id = traceId;

    if (Object.keys(rest).length > 0) {
        const attributes = cleanValue(rest);

        event.attributes = Buffer.byteLength(JSON.stringify(attributes)) > MAX_ATTRIBUTES_BYTES
            ? { truncated: true }
            : attributes;
    }

    return event;
}

function uuidFrom(text) {
    const hex = createHash('sha256').update(text).digest('hex');

    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function statOrNull(file) {
    try {
        return fs.statSync(file, { bigint: true });
    } catch {
        return null;
    }
}

const sameFile = (stat, state) =>
    stat !== null && String(stat.ino) === state.ino && String(stat.dev) === state.dev;

function readAt(fd, offset, length) {
    const buffer = Buffer.alloc(length);
    const bytes = fs.readSync(fd, buffer, 0, length, offset);

    return buffer.subarray(0, bytes);
}

const headHash = (fd, length) =>
    createHash('sha256').update(readAt(fd, 0, length)).digest('hex');

function createLogTailer({
    files,
    positionsFile,
    send,
    startAt = 'end',
    intervalMs = 2000,
    logger = console,
    now = Date.now
}) {
    let saved = {};
    let seed = randomBytes(8).toString('hex');

    try {
        const stored = JSON.parse(fs.readFileSync(positionsFile, 'utf8'));

        saved = stored.files || {};
        seed = stored.seed || seed;
    } catch (error) {
        if (error.code !== 'ENOENT') {
            logger.warn(`[LogTail] Could not read ${positionsFile}: ${error.message}`);
        }
    }

    const sources = files.map((file) => ({ ...file, fd: null, idle: 0 }));
    let firstPass = true;
    let next = 0;
    let failures = 0;
    let retryAt = 0;
    let timer = null;
    let running = null;
    let stopped = false;

    function persist() {
        try {
            fs.mkdirSync(path.dirname(positionsFile), { recursive: true });
            fs.writeFileSync(`${positionsFile}.tmp`, JSON.stringify({ seed, files: saved }));
            fs.renameSync(`${positionsFile}.tmp`, positionsFile);
        } catch (error) {
            logger.warn(`[LogTail] Could not save ${positionsFile}: ${error.message}`);
        }
    }

    function close(source) {
        if (source.fd !== null) fs.closeSync(source.fd);
        source.fd = null;
        source.idle = 0;
    }

    function freshState(stat, previous) {
        return {
            dev: String(stat.dev),
            ino: String(stat.ino),
            offset: 0,
            // Keeps event ids distinct when offsets start again.
            generation: previous ? previous.generation + 1 : 0,
            headLength: 0,
            head: '',
            skipping: false
        };
    }

    // The saved file may have been renamed while the agent was not running.
    function findRenamed(source, state) {
        const folder = path.dirname(source.path);

        try {
            return fs.readdirSync(folder)
                .map((name) => path.join(folder, name))
                .find((candidate) => sameFile(statOrNull(candidate), state)) || null;
        } catch {
            return null;
        }
    }

    function open(source) {
        let state = saved[source.path];
        const current = statOrNull(source.path);
        let target = source.path;

        if (state && !sameFile(current, state)) {
            target = findRenamed(source, state);

            if (!target) {
                if (!current) return false;
                state = freshState(current, state);
                target = source.path;
            }
        } else if (!current) {
            return false;
        } else if (!state) {
            state = freshState(current, null);

            // Only history that existed when the agent first saw the file is
            // skipped. A file created later is read from its beginning.
            if (firstPass && startAt === 'end') state.offset = Number(current.size);
        }

        source.fd = fs.openSync(target, 'r');

        if (state.offset > 0 && !state.head) {
            state.headLength = Math.min(HEAD_BYTES, state.offset);
            state.head = headHash(source.fd, state.headLength);
        }

        saved[source.path] = state;
        persist();

        return true;
    }

    function commit(source, position) {
        const state = saved[source.path];

        Object.assign(state, position);
        state.headLength = Math.min(HEAD_BYTES, state.offset);
        state.head = headHash(source.fd, state.headLength);
        persist();
    }

    // The next lines of one file, and the position to save once they are sent.
    function readBatch(source) {
        if (source.fd === null && !open(source)) return null;

        const state = saved[source.path];
        const size = Number(fs.fstatSync(source.fd).size);

        if (
            size < state.offset ||
            (state.headLength > 0 && headHash(source.fd, state.headLength) !== state.head)
        ) {
            logger.warn(`[LogTail] ${source.path} was truncated; reading it from the start`);
            Object.assign(state, {
                offset: 0, generation: state.generation + 1, headLength: 0, head: '', skipping: false
            });
        }

        const data = readAt(source.fd, state.offset, Math.min(CHUNK_BYTES, Math.max(0, size - state.offset)));
        const rotated = !sameFile(statOrNull(source.path), state);
        const events = [];
        let position = 0;
        let batchBytes = 0;
        let { skipping } = state;

        const add = (start, end) => {
            const line = data.toString('utf8', start, end).replace(/^\uFEFF/, '').replace(/\r$/, '');

            if (!line.trim()) return true;

            const event = parseLine(line, source.service);

            event.event_id = uuidFrom(
                `${seed}|${source.path}|${state.ino}|${state.generation}|${state.offset + start}`
            );
            event.timestamp = event.timestamp || new Date(now()).toISOString();

            const bytes = Buffer.byteLength(JSON.stringify(event));

            if (events.length >= MAX_EVENTS || batchBytes + bytes > MAX_BATCH_BYTES) return false;

            events.push(event);
            batchBytes += bytes;

            return true;
        };

        for (;;) {
            const newline = data.indexOf(10, position);

            if (newline === -1) break;
            if (!skipping && !add(position, newline)) break;

            skipping = false;
            position = newline + 1;
        }

        // A line longer than a whole chunk is cut; its remainder is dropped.
        if (position === 0 && data.length === CHUNK_BYTES) {
            if (!skipping) add(0, data.length);
            position = data.length;
            skipping = true;
        }

        if (position > 0) {
            source.idle = 0;

            return { events, position: { offset: state.offset + position, skipping } };
        }

        if (!rotated) return null;

        // Give the writer one more pass to finish with the old file.
        source.idle += 1;
        if (source.idle < 2) return null;

        if (data.length > 0) {
            if (!skipping) add(0, data.length);

            return { events, position: { offset: state.offset + data.length, skipping: false } };
        }

        const replacement = statOrNull(source.path);

        if (replacement) {
            close(source);
            saved[source.path] = freshState(replacement, state);
            persist();
        }

        return null;
    }

    async function deliver(source, batch) {
        if (batch.events.length > 0) {
            try {
                const response = await send(batch.events);

                if (response?.rejected > 0) {
                    logger.warn(
                        `[LogTail] Server rejected ${response.rejected} line(s): ${response.errors?.[0]?.error}`
                    );
                }
            } catch (error) {
                const status = error.response?.status;

                if (!DROP_STATUSES.includes(status)) {
                    failures += 1;

                    const retryAfter = Number(error.response?.headers?.['retry-after']) * 1000;
                    const wait = Math.min(
                        MAX_BACKOFF_MS,
                        retryAfter > 0 ? retryAfter : 1000 * 2 ** (failures - 1)
                    );

                    retryAt = now() + wait;
                    logger.warn(
                        `[LogTail] Could not send logs (${status || error.message}); retrying in ${Math.ceil(wait / 1000)}s`
                    );

                    return;
                }

                logger.error(`[LogTail] Server refused ${batch.events.length} line(s) (${status}); skipping them`);
            }
        }

        failures = 0;
        commit(source, batch.position);
    }

    // Sends at most one batch, taking the files in turn.
    async function pass() {
        if (now() < retryAt) return;

        for (let i = 0; i < sources.length; i += 1) {
            const source = sources[(next + i) % sources.length];
            let batch = null;

            try {
                batch = readBatch(source);
            } catch (error) {
                logger.warn(`[LogTail] Could not read ${source.path}: ${error.message}`);
                close(source);
            }

            if (batch) {
                next = (next + i + 1) % sources.length;
                await deliver(source, batch);
                break;
            }
        }

        // Every file has been looked at once before "new" means new.
        if (firstPass) {
            for (const source of sources) {
                if (source.fd === null) open(source);
            }
            firstPass = false;
        }
    }

    function tick() {
        if (!running) {
            running = pass()
                .catch((error) => logger.warn(`[LogTail] ${error.message}`))
                .finally(() => { running = null; });
        }

        return running;
    }

    function start() {
        const loop = async () => {
            await tick();
            if (!stopped) timer = setTimeout(loop, intervalMs);
        };

        loop();
    }

    async function stop() {
        stopped = true;
        clearTimeout(timer);
        await running;
        sources.forEach(close);
    }

    return { tick, start, stop };
}

module.exports = { createLogTailer, parseLogFiles, parseLine };
