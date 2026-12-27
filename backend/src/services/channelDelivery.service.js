const db = require('../config/db');
const { cleanString } = require('../utils/logRedaction');

// Remembers how the latest send to a channel went. Never throws: failing to
// record must not turn a delivered alert into a retry.
async function recordDelivery(channelId, ok, error = null) {
    try {
        await db.query(
            `UPDATE notification_channels
             SET last_delivery_at = NOW(), last_delivery_ok = $2, last_delivery_error = $3
             WHERE id = $1`,
            [channelId, ok, ok ? null : cleanString(String(error || 'Delivery failed')).slice(0, 300)]
        );
    } catch (err) {
        console.error(`Delivery status not saved (channel_id: ${channelId}):`, err.message);
    }
}

module.exports = { recordDelivery };
