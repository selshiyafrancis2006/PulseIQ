const db = require('../../config/db');
const { validateMonitorId } = require('./validation');

const getMonitorEvents = async (req, res) => {
    try {
        const { id } = req.params;

        if (!validateMonitorId(id)) {
            return res.status(400).json({ message: 'Invalid monitor ID' });
        }

        const result = await db.query(
            `
      SELECT
        me.id,
        me.type,
        me.message,
        me.response_time_ms,
        me.created_at,
        me.acknowledged_at,
        me.acknowledged_by
      FROM monitor_events me
      JOIN monitors m ON me.monitor_id = m.id
      WHERE me.monitor_id = $1
        AND m.user_id = $2
      ORDER BY me.created_at DESC
      LIMIT 100
      `,
            [id, req.user.id]
        );

        res.json(result.rows);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            message: 'Failed to fetch monitor events'
        });
    }
};

const acknowledgeMonitorEvent = async (req, res) => {
    try {
        const { id, eventId } = req.params;

        if (!validateMonitorId(id)) {
            return res.status(400).json({ message: 'Invalid monitor ID' });
        }

        if (!validateMonitorId(eventId)) {
            return res.status(400).json({ message: 'Invalid monitor event ID' });
        }

        const eventResult = await db.query(
            `
      SELECT me.id, me.type
      FROM monitor_events me
      JOIN monitors m ON me.monitor_id = m.id
      WHERE me.id = $1
        AND me.monitor_id = $2
        AND m.user_id = $3
      `,
            [eventId, id, req.user.id]
        );

        if (eventResult.rows.length === 0) {
            return res.status(404).json({ message: 'Monitor event not found' });
        }

        if (eventResult.rows[0].type !== 'DOWN') {
            return res.status(409).json({
                message: 'Only DOWN monitor events can be acknowledged'
            });
        }

        const result = await db.query(
            `
      UPDATE monitor_events me
      SET acknowledged_at = COALESCE(me.acknowledged_at, NOW()),
          acknowledged_by = COALESCE(me.acknowledged_by, $4)
      FROM monitors m
      WHERE me.id = $1
        AND me.monitor_id = $2
        AND m.id = me.monitor_id
        AND m.user_id = $3
        AND me.type = 'DOWN'
      RETURNING
        me.id,
        me.monitor_id,
        me.acknowledged_at,
        me.acknowledged_by
      `,
            [eventId, id, req.user.id, req.actor.id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ message: 'Monitor event not found' });
        }

        return res.json({
            message: 'Monitor event acknowledged',
            ...result.rows[0]
        });
    } catch (error) {
        console.error('Acknowledge monitor event failed:', error);
        return res.status(500).json({
            message: 'Failed to acknowledge monitor event'
        });
    }
};

module.exports = {
    getMonitorEvents,
    acknowledgeMonitorEvent
};
