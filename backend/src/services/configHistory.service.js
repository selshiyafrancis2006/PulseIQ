const db = require('../config/db');

const KEPT_PER_USER = 200;

// Never pass a secret, URL or email address as the detail. Never throws:
// failing to record must not fail a change that has already happened.
async function recordChange(userId, action, detail = null) {
    try {
        await db.query(
            'INSERT INTO config_changes (user_id, action, detail) VALUES ($1, $2, $3)',
            [userId, action, detail === null ? null : String(detail).slice(0, 200)]
        );
        await db.query(
            `DELETE FROM config_changes
             WHERE user_id = $1 AND id <= (
                 SELECT id FROM config_changes WHERE user_id = $1
                 ORDER BY id DESC OFFSET $2 LIMIT 1
             )`,
            [userId, KEPT_PER_USER]
        );
    } catch (error) {
        console.error('Configuration change not recorded:', error.message);
    }
}

async function listChanges(userId) {
    const { rows } = await db.query(
        `SELECT id, action, detail, created_at FROM config_changes
         WHERE user_id = $1 ORDER BY id DESC LIMIT 50`,
        [userId]
    );

    return rows;
}

module.exports = { recordChange, listChanges };
