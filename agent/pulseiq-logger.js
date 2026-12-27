// Structured logger that sends a Node.js application's logs to PulseIQ.
//
// Copy pulseiq-logger.js and log-redaction.js into your app (Node 18+):
//
//   const { createLogger } = require('./pulseiq-logger');
//   const log = createLogger({ service: 'checkout-api' });
//   log.info('order created', { order_id: 42 });
//   log.error('payment failed', { error, trace_id });
//   await log.shutdown();   // before your app exits
//
// Set PULSEIQ_BACKEND_URL and PULSEIQ_API_KEY (a host's key), or pass
// backendUrl and apiKey. Logging never blocks or throws into your app. While
// PulseIQ is unreachable, events wait in memory (the oldest are dropped when
// the buffer is full, and all are lost if the process is killed).

const { randomUUID } = require('crypto');
const { cleanString, cleanValue } = require('./log-redaction');

const LEVELS = ['debug', 'info', 'warn', 'error'];
const MAX_BATCH = 200;
const MAX_BATCH_BYTES = 700 * 1024;
const DROP_STATUSES = [400, 413, 422];
const MAX_BACKOFF_MS = 60000;
const WARN_EVERY_MS = 60000;

function createLogger(options = {}) {
    const backendUrl = (options.backendUrl || process.env.PULSEIQ_BACKEND_URL || '')
        .replace(/\/+$/, '')
        .replace(/\/api\/agent\/(metrics|logs)$/, '');
    const apiKey = options.apiKey || process.env.PULSEIQ_API_KEY;
    const output = options.logger || console;
    const minimum = Math.max(0, LEVELS.indexOf(options.level || 'debug'));
    const interval = Math.max(1000, options.flushIntervalMs || 5000);
    const maxBuffer = options.maxBufferSize || 5000;
    const enabled = Boolean(options.send || (backendUrl && apiKey));

    const send = options.send || (async (logs) => {
        const response = await fetch(`${backendUrl}/api/agent/logs`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKey },
            body: JSON.stringify({ logs }),
            signal: AbortSignal.timeout(5000)
        });

        if (!response.ok) {
            const error = new Error(`HTTP ${response.status}`);

            error.status = response.status;
            error.retryAfter = Number(response.headers.get('retry-after'));
            throw error;
        }
    });

    let buffer = [];
    let timer = null;
    let sending = null;
    let failures = 0;
    let dropped = 0;
    let warnedAt = -Infinity;

    function warn(message) {
        if (Date.now() - warnedAt < WARN_EVERY_MS) return;

        warnedAt = Date.now();
        output.warn(`[pulseiq-logger] ${message}`);
    }

    if (!enabled) warn('backendUrl/apiKey not configured; logs are not sent');

    function trim() {
        const excess = buffer.length - maxBuffer;

        if (excess <= 0) return;

        buffer.splice(0, excess);
        dropped += excess;
        warn('buffer is full; dropping the oldest events');
    }

    function takeBatch() {
        let bytes = 0;
        let count = 0;

        while (count < Math.min(buffer.length, MAX_BATCH)) {
            bytes += Buffer.byteLength(JSON.stringify(buffer[count]));
            if (bytes > MAX_BATCH_BYTES && count > 0) break;
            count += 1;
        }

        return buffer.splice(0, count);
    }

    function schedule(delay) {
        if (timer || buffer.length === 0) return;

        timer = setTimeout(() => {
            timer = null;
            flush();
        }, delay);
        timer.unref?.();
    }

    // Sends one batch. Resolves to false when it has to be retried.
    function flush() {
        if (sending) return sending;
        if (buffer.length === 0) return Promise.resolve(true);

        clearTimeout(timer);
        timer = null;

        const batch = takeBatch();
        let delay = buffer.length >= MAX_BATCH ? 1000 : interval;

        sending = Promise.resolve()
            .then(() => send(batch))
            .then(() => {
                failures = 0;
                return true;
            })
            .catch((error) => {
                if (DROP_STATUSES.includes(error.status)) {
                    dropped += batch.length;
                    warn(`server refused ${batch.length} event(s) (${error.status})`);
                    return true;
                }

                buffer = batch.concat(buffer);
                trim();
                failures += 1;
                delay = Math.min(
                    MAX_BACKOFF_MS,
                    error.retryAfter > 0 ? error.retryAfter * 1000 : 1000 * 2 ** failures
                );
                warn(`could not send logs (${error.message}); retrying`);
                return false;
            })
            .finally(() => {
                sending = null;
                schedule(delay);
            });

        return sending;
    }

    function write(level, message, attributes) {
        if (!enabled || LEVELS.indexOf(level) < minimum) return;

        try {
            const { trace_id: traceId, ...rest } = attributes || {};
            const event = {
                event_id: randomUUID(),
                level: level.toUpperCase(),
                message: cleanString(String(message).slice(0, 8000)) || '(empty message)',
                timestamp: new Date().toISOString(),
                source: 'node-logger'
            };

            if (options.service) event.service = options.service;
            if (typeof traceId === 'string' && /^[0-9a-f]{32}$/i.test(traceId)) event.trace_id = traceId;

            if (Object.keys(rest).length > 0) {
                const cleaned = cleanValue(rest);

                event.attributes = Buffer.byteLength(JSON.stringify(cleaned)) > 8192
                    ? { truncated: true }
                    : cleaned;
            }

            buffer.push(event);
            trim();
            schedule(buffer.length >= MAX_BATCH ? 1000 : interval);
        } catch (error) {
            warn(`could not record an event: ${error.message}`);
        }
    }

    // Sends what is buffered, giving up on the first failure or the timeout.
    async function shutdown(timeoutMs = 3000) {
        let deadline;
        let expired = false;
        const timeout = new Promise((resolve) => {
            deadline = setTimeout(() => {
                expired = true;
                resolve();
            }, timeoutMs);
        });

        const drain = async () => {
            while (!expired && (buffer.length > 0 || sending)) {
                if (!(await flush())) break;
            }
        };

        await Promise.race([drain(), timeout]);
        clearTimeout(deadline);
        clearTimeout(timer);
        timer = null;
    }

    return {
        debug: (message, attributes) => write('debug', message, attributes),
        info: (message, attributes) => write('info', message, attributes),
        warn: (message, attributes) => write('warn', message, attributes),
        error: (message, attributes) => write('error', message, attributes),
        flush,
        shutdown,
        stats: () => ({ buffered: buffer.length, dropped })
    };
}

module.exports = { createLogger };
