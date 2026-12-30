const db = require('../../config/db');
const { OFFLINE_THRESHOLD_SECONDS } = require('../../utils/hostStatus');
const { validateMonitorId } = require('./validation');

const getMonitorLocations = async (req, res) => {
    try {
        const id = Number(req.params.id);

        if (!validateMonitorId(req.params.id)) {
            return res.status(400).json({ message: 'Invalid monitor ID' });
        }

        const monitor = await db.query(
            'SELECT id, interval_seconds FROM monitors WHERE id = $1 AND user_id = $2',
            [id, req.user.id]
        );

        if (!monitor.rows.length) {
            return res.status(404).json({ message: 'Monitor not found' });
        }

        const result = await db.query(
            `SELECT
                h.id AS host_id,
                h.name AS host_name,
                h.last_seen_at,
                CASE
                    WHEN h.last_seen_at IS NULL THEN 'pending'
                    WHEN h.last_seen_at < NOW() -
                        ($2::int * INTERVAL '1 second') THEN 'offline'
                    ELSE 'online'
                END AS agent_status,
                ml.created_at AS assigned_at,
                latest.status AS last_status,
                latest.checked_at AS last_checked_at,
                COALESCE(
                    latest.checked_at >= NOW() - (
                        GREATEST(60, $3::int * 2) * INTERVAL '1 second'
                    ),
                    FALSE
                ) AS result_is_fresh
             FROM monitor_locations ml
             JOIN hosts h ON h.id = ml.host_id
             LEFT JOIN LATERAL (
                SELECT status, checked_at
                FROM monitor_location_results
                WHERE monitor_id = ml.monitor_id
                  AND host_id = ml.host_id
                ORDER BY checked_at DESC, id DESC
                LIMIT 1
             ) latest ON true
             WHERE ml.monitor_id = $1
             ORDER BY h.name`,
            [id, OFFLINE_THRESHOLD_SECONDS, monitor.rows[0].interval_seconds]
        );

        const quorum = await db.query(
            'SELECT quorum FROM monitors WHERE id = $1',
            [id]
        );

        return res.json({
            quorum: quorum.rows[0].quorum,
            locations: result.rows
        });
    } catch (error) {
        console.error('Get monitor locations failed:', error);
        return res.status(500).json({
            message: 'Failed to fetch monitor locations'
        });
    }
};

const updateMonitorLocations = async (req, res) => {
    const client = await db.connect();

    try {
        const id = Number(req.params.id);
        const { host_ids, quorum = 1 } = req.body || {};

        if (!validateMonitorId(req.params.id)) {
            return res.status(400).json({ message: 'Invalid monitor ID' });
        }

        if (
            !Array.isArray(host_ids) ||
            host_ids.some(hostId =>
                !Number.isSafeInteger(hostId) || hostId <= 0 || hostId > 2147483647
            ) ||
            new Set(host_ids).size !== host_ids.length
        ) {
            return res.status(400).json({
                message: 'host_ids must be an array of unique positive integers'
            });
        }

        if (
            !Number.isSafeInteger(quorum) ||
            quorum < 1 ||
            quorum > host_ids.length + 1
        ) {
            return res.status(400).json({
                message: 'quorum must be between 1 and the number of assigned agents plus the central checker'
            });
        }

        await client.query('BEGIN');

        const monitor = await client.query(
            `SELECT id, monitor_type
             FROM monitors
             WHERE id = $1 AND user_id = $2
             FOR UPDATE`,
            [id, req.user.id]
        );

        if (!monitor.rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ message: 'Monitor not found' });
        }

        // A heartbeat monitor has no target to probe, so agents cannot check it.
        if (monitor.rows[0].monitor_type === 'HEARTBEAT' && host_ids.length) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                message: 'Heartbeat monitors cannot use agent locations'
            });
        }

        if (host_ids.length) {
            const hosts = await client.query(
                `SELECT id FROM hosts
                 WHERE user_id = $1 AND id = ANY($2::int[])`,
                [req.user.id, host_ids]
            );

            if (hosts.rows.length !== host_ids.length) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    message: 'Every host must belong to your account'
                });
            }
        }

        await client.query(
            'DELETE FROM monitor_locations WHERE monitor_id = $1',
            [id]
        );

        for (const hostId of host_ids) {
            await client.query(
                `INSERT INTO monitor_locations (monitor_id, host_id)
                 VALUES ($1, $2)`,
                [id, hostId]
            );
        }

        await client.query(
            'UPDATE monitors SET quorum = $1 WHERE id = $2',
            [quorum, id]
        );

        await client.query('COMMIT');

        return res.json({
            monitor_id: id,
            host_ids,
            quorum
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Update monitor locations failed:', error);
        return res.status(500).json({
            message: 'Failed to update monitor locations'
        });
    } finally {
        client.release();
    }
};

module.exports = {
    getMonitorLocations,
    updateMonitorLocations
};
