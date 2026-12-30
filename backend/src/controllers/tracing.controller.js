const apmService = require('../services/apm.service');
const tracingService = require('../services/tracing.service');

// Returns the validated host id, or sends the error response and returns null.
async function resolveOwnedHost(req, res) {
    const raw = req.query.host_id;

    if (!raw) {
        res.status(400).json({ error: 'host_id is required' });
        return null;
    }

    if (!/^[1-9]\d{0,9}$/.test(String(raw)) || Number(raw) > 2147483647) {
        res.status(400).json({ error: 'Invalid host_id' });
        return null;
    }

    const hostId = Number(raw);
    const owns = await apmService.verifyHostOwnership(hostId, req.user.id);

    if (!owns) {
        res.status(404).json({ error: 'Host not found' });
        return null;
    }

    return hostId;
}

// GET /api/apm/traces/:ref?host_id=  (ref = 32-hex trace id or traces.id)
const getTraceDetail = async (req, res, next) => {
    try {
        const ref = String(req.params.ref || '');

        // Not a trace reference (e.g. /traces/summary): let other routes match.
        if (!tracingService.TRACE_ID_RE.test(ref) && !/^\d+$/.test(ref)) {
            return next();
        }

        const hostId = await resolveOwnedHost(req, res);
        if (hostId === null) return;

        const detail = await tracingService.fetchTraceDetail(hostId, ref);

        if (!detail) {
            return res.status(404).json({ error: 'Trace not found' });
        }

        return res.json(detail);
    } catch (err) {
        console.error(err);
        return res.status(500).json({ error: 'Failed to fetch trace' });
    }
};

// GET /api/apm/errors?host_id=&range=&limit=
const getErrorGroups = async (req, res) => {
    try {
        const hostId = await resolveOwnedHost(req, res);
        if (hostId === null) return;

        const range = req.query.range === undefined ? '24h' : String(req.query.range);

        if (!tracingService.isValidErrorRange(range)) {
            return res.status(400).json({
                error: `range must be one of: ${Object.keys(tracingService.ERROR_RANGES).join(', ')}`
            });
        }

        let limit = 50;

        if (req.query.limit !== undefined) {
            limit = Number(req.query.limit);

            if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
                return res.status(400).json({ error: 'limit must be an integer from 1 to 200' });
            }
        }

        const groups = await tracingService.fetchErrorGroups(hostId, { range, limit });

        return res.json(groups);
    } catch (err) {
        console.error(err);
        return res.status(500).json({ error: 'Failed to fetch errors' });
    }
};

module.exports = {
    getTraceDetail,
    getErrorGroups
};
