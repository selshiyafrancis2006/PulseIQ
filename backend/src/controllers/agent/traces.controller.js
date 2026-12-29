const pool = require('../../config/db');
const tracingService = require('../../services/tracing.service');

// ---- APM batch ingestion -------------------------------------------------
const MAX_TRACE_BATCH_SIZE = 100;
const TRACE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const TRACE_MAX_FUTURE_MS = 60 * 1000;

// Service model fields. All are optional; max lengths match the traces columns.
const SERVICE_FIELD_LIMITS = {
    service_name: 100,
    environment: 50,
    service_version: 50
};

// Older middleware versions send the name as `service`.
function readServiceFields(source) {
    return {
        service_name: source.service_name !== undefined
            ? source.service_name
            : source.service,
        environment: source.environment,
        service_version: source.service_version
    };
}

function validateServiceFields(source) {
    const fields = readServiceFields(source);

    for (const [field, max] of Object.entries(SERVICE_FIELD_LIMITS)) {
        const value = fields[field];

        if (value === undefined || value === null) {
            continue;
        }

        if (
            typeof value !== 'string' ||
            value.trim().length > max ||
            /[\x00-\x1F\x7F]/.test(value)
        ) {
            return `Invalid ${field}`;
        }
    }

    return null;
}

// An empty or missing value is stored as NULL (service_name then falls back
// to the host's name in the database).
function normalizeServiceFields(source) {
    const fields = readServiceFields(source);
    const result = {};

    for (const field of Object.keys(SERVICE_FIELD_LIMITS)) {
        const value = fields[field];

        result[field] = typeof value === 'string' && value.trim()
            ? value.trim()
            : null;
    }

    return result;
}

function validateTraceInput(trace) {
    if (!trace || typeof trace !== 'object' || Array.isArray(trace)) {
        return 'Invalid trace payload';
    }

    const { method, route, status_code, duration_ms, timestamp } = trace;

    if (
        typeof method !== 'string' ||
        !method.trim() ||
        method.trim().length > 10 ||
        /[\x00-\x1F\x7F]/.test(method)
    ) {
        return 'Invalid method';
    }

    if (
        typeof route !== 'string' ||
        !route.trim() ||
        route.trim().length > 255 ||
        /[\x00-\x1F\x7F]/.test(route)
    ) {
        return 'Invalid route';
    }

    if (
        status_code !== undefined &&
        status_code !== null &&
        (!Number.isInteger(status_code) ||
            status_code < 100 ||
            status_code > 599)
    ) {
        return 'Invalid status_code';
    }

    if (
        duration_ms !== undefined &&
        duration_ms !== null &&
        (!Number.isInteger(duration_ms) ||
            duration_ms < 0 ||
            duration_ms > 2147483647)
    ) {
        return 'Invalid duration_ms';
    }

    if (
        timestamp !== undefined &&
        timestamp !== null &&
        (typeof timestamp !== 'string' || Number.isNaN(Date.parse(timestamp)))
    ) {
        return 'Invalid timestamp';
    }

    return validateServiceFields(trace);
}

// Batched traces are buffered by the client before sending, so they may carry
// the moment the request actually finished. Out-of-window values (stale or
// future clocks) fall back to server time instead of being trusted.
function resolveTraceTimestamp(timestamp, now = Date.now()) {
    if (typeof timestamp !== 'string') {
        return new Date(now).toISOString();
    }

    const parsed = Date.parse(timestamp);

    if (
        Number.isNaN(parsed) ||
        parsed < now - TRACE_MAX_AGE_MS ||
        parsed > now + TRACE_MAX_FUTURE_MS
    ) {
        return new Date(now).toISOString();
    }

    return new Date(parsed).toISOString();
}

async function receiveTrace(req, res) {
    try {
        const body = req.body;

        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return res.status(400).json({ error: 'Invalid trace payload' });
        }

        const { method, route, status_code, duration_ms } = body;

        if (
            typeof method !== 'string' ||
            !method.trim() ||
            method.trim().length > 10 ||
            /[\x00-\x1F\x7F]/.test(method)
        ) {
            return res.status(400).json({ error: 'Invalid method' });
        }

        if (
            typeof route !== 'string' ||
            !route.trim() ||
            route.trim().length > 255 ||
            /[\x00-\x1F\x7F]/.test(route)
        ) {
            return res.status(400).json({ error: 'Invalid route' });
        }

        if (
            status_code !== undefined &&
            status_code !== null &&
            (!Number.isInteger(status_code) ||
                status_code < 100 ||
                status_code > 599)
        ) {
            return res.status(400).json({ error: 'Invalid status_code' });
        }

        if (
            duration_ms !== undefined &&
            duration_ms !== null &&
            (!Number.isInteger(duration_ms) ||
                duration_ms < 0 ||
                duration_ms > 2147483647)
        ) {
            return res.status(400).json({ error: 'Invalid duration_ms' });
        }

        const serviceProblem = validateServiceFields(body);

        if (serviceProblem) {
            return res.status(400).json({ error: serviceProblem });
        }

        const labels = normalizeServiceFields(body);

        // Preserve service metadata and real distributed trace identifiers.
        const traceFields = tracingService.extractTraceFields(body);

        const result = await pool.query(
            `INSERT INTO traces
                (host_id, method, route, status_code, duration_ms,
                 service_name, environment, service_version,
                 trace_id, span_id, parent_span_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
             RETURNING *`,
            [
                req.agentHost.id,
                method.trim().toUpperCase(),
                route.trim(),
                status_code ?? null,
                duration_ms ?? null,
                labels.service_name,
                labels.environment,
                labels.service_version,
                traceFields.trace_id,
                traceFields.span_id,
                traceFields.parent_span_id
            ]
        );

        try {
            await tracingService.saveDetails(req.agentHost.id, [
                tracingService.prepareDetails(body)
            ]);
        } catch (detailErr) {
            console.error('Agent trace detail ingestion error:', detailErr);
        }
        return res.status(201).json(result.rows[0]);
    } catch (err) {
        console.error('Agent trace ingestion error:', err);
        return res.status(500).json({
            error: 'Failed to save trace'
        });
    }
}

async function receiveTraceBatch(req, res) {
    try {
        const body = req.body;

        if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.traces)) {
            return res.status(400).json({ error: 'traces must be an array' });
        }

        const { traces } = body;

        if (traces.length === 0) {
            return res.status(400).json({ error: 'traces must not be empty' });
        }

        if (traces.length > MAX_TRACE_BATCH_SIZE) {
            return res.status(400).json({
                error: `A batch can contain at most ${MAX_TRACE_BATCH_SIZE} traces`
            });
        }

        const acceptedTraces = [];
        const errors = [];

        for (let i = 0; i < traces.length; i += 1) {
            const problem = validateTraceInput(traces[i]);

            if (problem) {
                errors.push({ index: i, error: problem });
            } else {
                acceptedTraces.push(traces[i]);
            }
        }

        if (acceptedTraces.length > 0) {
            const now = Date.now();
            const methods = [];
            const routes = [];
            const statusCodes = [];
            const durations = [];
            const timestamps = [];
            const serviceNames = [];
            const environments = [];
            const serviceVersions = [];
            const traceIds = [];
            const spanIds = [];
            const parentSpanIds = [];

            for (const trace of acceptedTraces) {
                methods.push(trace.method.trim().toUpperCase());
                routes.push(trace.route.trim());
                statusCodes.push(trace.status_code ?? null);
                durations.push(trace.duration_ms ?? null);
                timestamps.push(resolveTraceTimestamp(trace.timestamp, now));

                const labels = normalizeServiceFields(trace);
                serviceNames.push(labels.service_name);
                environments.push(labels.environment);
                serviceVersions.push(labels.service_version);

                const traceFields = tracingService.extractTraceFields(trace);
                traceIds.push(traceFields.trace_id);
                spanIds.push(traceFields.span_id);
                parentSpanIds.push(traceFields.parent_span_id);
            }

            await pool.query(
                `INSERT INTO traces
                    (host_id, method, route, status_code, duration_ms, timestamp,
                     service_name, environment, service_version,
                     trace_id, span_id, parent_span_id)
                 SELECT $1::int, t.method, t.route, t.status_code, t.duration_ms, t.ts,
                        t.service_name, t.environment, t.service_version,
                        t.trace_id, t.span_id, t.parent_span_id
                 FROM unnest(
                    $2::varchar[],
                    $3::varchar[],
                    $4::int[],
                    $5::int[],
                    $6::timestamptz[],
                    $7::varchar[],
                    $8::varchar[],
                    $9::varchar[],
                    $10::varchar[],
                    $11::varchar[],
                    $12::varchar[]
                 ) AS t(method, route, status_code, duration_ms, ts,
                        service_name, environment, service_version,
                        trace_id, span_id, parent_span_id)`,
                [
                    req.agentHost.id,
                    methods,
                    routes,
                    statusCodes,
                    durations,
                    timestamps,
                    serviceNames,
                    environments,
                    serviceVersions,
                    traceIds,
                    spanIds,
                    parentSpanIds
                ]
            );

            try {
                await tracingService.saveDetails(
                    req.agentHost.id,
                    acceptedTraces.map(trace => tracingService.prepareDetails(trace))
                );
            } catch (detailErr) {
                console.error('Agent trace batch detail ingestion error:', detailErr);
            }
        }
        return res.status(201).json({
            host_id: req.agentHost.id,
            accepted: acceptedTraces.length,
            rejected: errors.length,
            errors
        });
    } catch (err) {
        console.error('Agent trace batch ingestion error:', err);
        return res.status(500).json({ error: 'Failed to save traces' });
    }
}

module.exports = {
    receiveTrace,
    receiveTraceBatch
};
