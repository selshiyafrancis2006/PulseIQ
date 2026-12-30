const apmService = require('../services/apm.service');
const { resolveApmRange, APM_RANGES } = require('../utils/apmRange');
const { parseTraceQuery, parseServiceParam } = require('../utils/apmTraceQuery');

// Shared request checks. Returns { hostId, range, service } or null once it
// has already sent the error response. `service` is the optional filter.
// A repeated query parameter arrives as an array, so the type matters too.
const isHostId = (value) => typeof value === 'string' && /^[1-9]\d{0,9}$/.test(value) && Number(value) <= 2147483647;

const parseRequest = async (req, res, { needsRange }) => {

    const hostId = req.query.host_id;

    if (!hostId) {
        res.status(400).json({ error: 'host_id is required' });
        return null;
    }

    if (!isHostId(hostId)) {
        res.status(400).json({ error: 'host_id must be a number' });
        return null;
    }

    let range = null;

    if (needsRange) {
        range = resolveApmRange(req.query.range);

        if (!range) {
            res.status(400).json({
                error: `range must be one of: ${Object.keys(APM_RANGES).join(', ')}`
            });
            return null;
        }
    }

    const service = parseServiceParam(req.query.service);

    if (service.error) {
        res.status(400).json({ error: service.error });
        return null;
    }

    const owns = await apmService.verifyHostOwnership(hostId, req.user.id);

    if (!owns) {
        res.status(404).json({ error: 'Host not found' });
        return null;
    }

    return { hostId, range, service: service.value };
};

// host_id check and ownership, then the validated trace query.
const getTraces = async (req, res) => {
    try {

        const hostId = req.query.host_id;

        if (!hostId) {
            return res.status(400).json({ error: 'host_id is required' });
        }

        if (!isHostId(hostId)) {
            return res.status(400).json({ error: 'host_id must be a number' });
        }

        const parsed = parseTraceQuery(req.query);

        if (parsed.error) {
            return res.status(400).json({ error: parsed.error });
        }

        const owns = await apmService.verifyHostOwnership(hostId, req.user.id);

        if (!owns) {
            return res.status(404).json({ error: 'Host not found' });
        }

        const { range, ...filters } = parsed.value; // filters includes service

        const result = await apmService.fetchTraces(hostId, {
            ...filters,
            rangeSeconds: range.seconds
        });

        res.json(result);

    } catch (err) {
        console.error(err);
        res.status(500).json({
            error: 'Failed to fetch traces'
        });
    }
};

const getRouteDetail = async (req, res) => {
    try {

        const hostId = req.query.host_id;

        if (!hostId) {
            return res.status(400).json({ error: 'host_id is required' });
        }

        if (!isHostId(hostId)) {
            return res.status(400).json({ error: 'host_id must be a number' });
        }

        const parsed = parseTraceQuery(req.query, { requireRoute: true });

        if (parsed.error) {
            return res.status(400).json({ error: parsed.error });
        }

        const owns = await apmService.verifyHostOwnership(hostId, req.user.id);

        if (!owns) {
            return res.status(404).json({ error: 'Host not found' });
        }

        const { range, method, route, service } = parsed.value;

        const detail = await apmService.fetchRouteDetail(
            hostId,
            method,
            route,
            range.seconds,
            range.bucketSeconds,
            service
        );

        res.json({
            range: range.key,
            service,
            bucket_seconds: range.bucketSeconds,
            ...detail
        });

    } catch (err) {
        console.error(err);
        res.status(500).json({
            error: 'Failed to fetch route detail'
        });
    }
};

const getRouteSummary = async (req, res) => {
    try {

        const parsed = await parseRequest(req, res, { needsRange: true });
        if (!parsed) return;

        const summary = await apmService.fetchRouteSummary(
            parsed.hostId,
            parsed.range.seconds,
            parsed.range.key,
            parsed.service
        );

        res.json(summary);

    } catch (err) {
        console.error(err);
        res.status(500).json({
            error: 'Failed to fetch route summary'
        });
    }
};

const getOverview = async (req, res) => {
    try {

        const parsed = await parseRequest(req, res, { needsRange: true });
        if (!parsed) return;

        const overview = await apmService.fetchOverview(
            parsed.hostId,
            parsed.range.seconds,
            parsed.range.key,
            parsed.service
        );

        res.json({ range: parsed.range.key, service: parsed.service, ...overview });

    } catch (err) {
        console.error(err);
        res.status(500).json({
            error: 'Failed to fetch APM overview'
        });
    }
};

const getTimeSeries = async (req, res) => {
    try {

        const parsed = await parseRequest(req, res, { needsRange: true });
        if (!parsed) return;

        const points = await apmService.fetchTimeSeries(
            parsed.hostId,
            parsed.range.seconds,
            parsed.range.bucketSeconds,
            null,
            parsed.service
        );

        res.json({
            range: parsed.range.key,
            service: parsed.service,
            bucket_seconds: parsed.range.bucketSeconds,
            points
        });

    } catch (err) {
        console.error(err);
        res.status(500).json({
            error: 'Failed to fetch APM time series'
        });
    }
};

// Per-service health. host_id is optional: without it the list covers every
// host the user owns (used by the Service Health page).
const getServices = async (req, res) => {
    try {

        const range = resolveApmRange(req.query.range);

        if (!range) {
            return res.status(400).json({
                error: `range must be one of: ${Object.keys(APM_RANGES).join(', ')}`
            });
        }

        let hostId = null;

        if (req.query.host_id !== undefined && req.query.host_id !== '') {

            hostId = req.query.host_id;

            if (typeof hostId !== 'string' || !/^\d{1,9}$/.test(hostId)) {
                return res.status(400).json({ error: 'host_id must be a number' });
            }

            const owns = await apmService.verifyHostOwnership(hostId, req.user.id);

            if (!owns) {
                return res.status(404).json({ error: 'Host not found' });
            }

            hostId = Number(hostId);
        }

        const services = await apmService.fetchServices(req.user.id, {
            hostId,
            rangeSeconds: range.seconds
        });

        res.json({ range: range.key, services });

    } catch (err) {
        console.error(err);
        res.status(500).json({
            error: 'Failed to fetch APM services'
        });
    }
};

module.exports = {
    getServices,
    getTraces,
    getRouteSummary,
    getOverview,
    getTimeSeries,
    getRouteDetail
};