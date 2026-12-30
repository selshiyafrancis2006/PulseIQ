const anomalyService = require('../services/anomaly.service');
const { isKnownAnomalyMetric } = require('../config/anomalyMetrics');

const parseHostId = (value) => {
    if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) {
        return null;
    }

    const parsed = Number(value);

    return Number.isSafeInteger(parsed) && parsed <= 2147483647 ? parsed : null;
};

const getHostId = async (req, res) => {
    const rawHostId = req.query.host_id;

    if (rawHostId === undefined || rawHostId === '') {
        res.status(400).json({ error: 'host_id is required' });
        return null;
    }

    const hostId = parseHostId(rawHostId);

    if (hostId === null) {
        res.status(400).json({ error: 'host_id must be a positive integer' });
        return null;
    }

    const owns = await anomalyService.verifyHostOwnership(hostId, req.user.id);

    if (!owns) {
        res.status(404).json({ error: 'Host not found' });
        return null;
    }

    return hostId;
};

const getAnomalies = async (req, res) => {
    try {
        const hostId = await getHostId(req, res);
        if (hostId === null) return;

        const query = req.query || {};
        const filters = {};

        if (query.metric_name !== undefined) {
            if (typeof query.metric_name !== 'string' ||
                !isKnownAnomalyMetric(query.metric_name)) {
                return res.status(400).json({ error: 'Unknown anomaly metric_name' });
            }
            filters.metric_name = query.metric_name;
        }

        if (query.severity !== undefined) {
            if (!['warning', 'critical'].includes(query.severity)) {
                return res.status(400).json({ error: 'severity must be warning or critical' });
            }
            filters.severity = query.severity;
        }

        if (query.status !== undefined) {
            if (!['open', 'acknowledged', 'expected', 'not_anomaly'].includes(query.status)) {
                return res.status(400).json({ error: 'Invalid anomaly status' });
            }
            filters.status = query.status;
        }

        if (query.source !== undefined) {
            if (typeof query.source !== 'string' || query.source.length > 32) {
                return res.status(400).json({ error: 'Invalid anomaly source' });
            }
            filters.source = query.source;
        }

        for (const key of ['from', 'to']) {
            if (query[key] !== undefined) {
                if (typeof query[key] !== 'string' || !Number.isFinite(Date.parse(query[key]))) {
                    return res.status(400).json({ error: `${key} must be a valid date` });
                }
                filters[key] = new Date(query[key]).toISOString();
            }
        }

        if (filters.from && filters.to && Date.parse(filters.from) > Date.parse(filters.to)) {
            return res.status(400).json({ error: 'from must be earlier than or equal to to' });
        }

        const parsePageNumber = (value, fallback, maximum) => {
            if (value === undefined) return fallback;
            if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value)) return null;
            const parsed = Number(value);
            return Number.isSafeInteger(parsed) && parsed <= maximum ? parsed : null;
        };

        const limit = parsePageNumber(query.limit, 50, 200);
        const offset = parsePageNumber(query.offset, 0, 2147483647);

        if (limit === null || limit < 1 || offset === null) {
            return res.status(400).json({
                error: 'limit must be 1-200 and offset must be a non-negative integer'
            });
        }

        filters.limit = limit;
        filters.offset = offset;

        const anomalies = await anomalyService.fetchAnomalies(hostId, filters);
        return res.json(anomalies);
    } catch (err) {
        console.error(err);
        return res.status(500).json({ error: 'Failed to fetch anomalies' });
    }
};
const getDetectionStatus = async (req, res) => {
    try {
        const hostId = await getHostId(req, res);
        if (hostId === null) return;

        const status = await anomalyService.fetchDetectionState(hostId);
        return res.json(status);
    } catch (err) {
        console.error(err);
        return res.status(500).json({ error: 'Failed to fetch anomaly detection status' });
    }
};


const updateAnomalyStatus = async (req, res) => {
    try {
        const id = String(req.params.id || '');

        if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)) ||
            Number(id) > 2147483647) {
            return res.status(400).json({ error: 'A valid anomaly id is required' });
        }

        const allowedStatuses = ['open', 'acknowledged', 'expected', 'not_anomaly'];
        const status = req.body?.status;

        if (!allowedStatuses.includes(status)) {
            return res.status(400).json({
                error: 'status must be open, acknowledged, expected, or not_anomaly'
            });
        }

        const anomaly = await anomalyService.updateAnomalyStatus(
            Number(id),
            req.user.id,
            req.actor.id,
            status
        );

        if (!anomaly) {
            return res.status(404).json({ error: 'Anomaly not found' });
        }

        return res.json({ message: 'Anomaly status updated', ...anomaly });
    } catch (err) {
        console.error('Failed to update anomaly status:', err);
        return res.status(500).json({ error: 'Failed to update anomaly status' });
    }
};

const muteAnomalySeries = async (req, res) => {
    try {
        const { host_id, metric_name, service_name, route, duration_minutes } = req.body || {};

        const hostId = parseHostId(
            typeof host_id === 'number' ? String(host_id) : host_id
        );

        if (hostId === null) {
            return res.status(400).json({ error: 'A valid host_id is required' });
        }

        if (typeof metric_name !== 'string' || !isKnownAnomalyMetric(metric_name)) {
            return res.status(400).json({ error: 'A known anomaly metric_name is required' });
        }

        if (
            (service_name != null && (typeof service_name !== 'string' || service_name.length > 255)) ||
            (route != null && (typeof route !== 'string' || route.length > 255))
        ) {
            return res.status(400).json({ error: 'Invalid service_name or route' });
        }

        if (!Number.isInteger(duration_minutes) ||
            duration_minutes < 1 || duration_minutes > 10080) {
            return res.status(400).json({
                error: 'duration_minutes must be an integer between 1 and 10080'
            });
        }

        const mute = await anomalyService.muteAnomalySeries(
            req.user.id,
            hostId,
            metric_name,
            service_name || '',
            route || '',
            duration_minutes
        );

        if (!mute) {
            return res.status(404).json({ error: 'Host not found' });
        }

        return res.status(201).json({ message: 'Anomaly series muted', ...mute });
    } catch (err) {
        console.error('Failed to mute anomaly series:', err);
        return res.status(500).json({ error: 'Failed to mute anomaly series' });
    }
};
const getAnomalyMutes = async (req, res) => {
    try {
        const hostId = await getHostId(req, res);
        if (hostId === null) return;

        const mutes = await anomalyService.fetchAnomalyMutes(req.user.id, hostId);
        return res.json(mutes);
    } catch (err) {
        console.error('Failed to fetch anomaly mutes:', err);
        return res.status(500).json({ error: 'Failed to fetch anomaly mutes' });
    }
};

const cancelAnomalyMute = async (req, res) => {
    try {
        const id = String(req.params.id || '');

        if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)) ||
            Number(id) > 2147483647) {
            return res.status(400).json({ error: 'A valid mute id is required' });
        }

        const mute = await anomalyService.cancelAnomalyMute(Number(id), req.user.id);

        if (!mute) {
            return res.status(404).json({ error: 'Anomaly mute not found' });
        }

        return res.json({ message: 'Anomaly mute cancelled', ...mute });
    } catch (err) {
        console.error('Failed to cancel anomaly mute:', err);
        return res.status(500).json({ error: 'Failed to cancel anomaly mute' });
    }
};
module.exports = {
    getAnomalies,
    getDetectionStatus,
    updateAnomalyStatus,
    muteAnomalySeries,
    getAnomalyMutes,
    cancelAnomalyMute
};
