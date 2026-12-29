const bcrypt = require('bcryptjs');

const pool = require('../config/db');

const ROLES = ['viewer', 'editor'];
const MAX_MEMBERS = 20;

async function listMembers(ownerId) {
    const { rows } = await pool.query(
        `SELECT id, email, role FROM users
         WHERE account_owner_id = $1 ORDER BY email`,
        [ownerId]
    );

    return rows;
}

// Returns { member } or { status, error }. A member gets no default alert
// rules: they see the owner's.
async function addMember(ownerId, email, password, role) {
    const hashed = await bcrypt.hash(password, 10);
    const client = await pool.connect();

    try {
        await client.query('BEGIN');
        // Parallel requests for one owner take turns, so the limit holds.
        const { rows: ownerRows } = await client.query(
            'SELECT 1 FROM users WHERE id = $1 FOR UPDATE',
            [ownerId]
        );
        if (!ownerRows.length) {
            await client.query('ROLLBACK');
            return { status: 404, error: 'Account owner not found' };
        }

        const { rows: [counts] } = await client.query(
            `SELECT
                (SELECT COUNT(*)::int FROM users WHERE account_owner_id = $1) AS members,
                EXISTS (SELECT 1 FROM users WHERE LOWER(BTRIM(email)) = $2) AS taken`,
            [ownerId, email]
        );

        if (counts.taken || counts.members >= MAX_MEMBERS) {
            await client.query('ROLLBACK');
            return counts.taken
                ? { status: 409, error: 'That email already has an account' }
                : { status: 403, error: `A team can have at most ${MAX_MEMBERS} members` };
        }

        const { rows: [member] } = await client.query(
            `INSERT INTO users (email, password, account_owner_id, role)
             VALUES ($1, $2, $3, $4)
             RETURNING id, email, role`,
            [email, hashed, ownerId, role]
        );

        await client.query('COMMIT');
        return { member };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        if (error.code === '23505') return { status: 409, error: 'That email already has an account' };
        throw error;
    } finally {
        client.release();
    }
}

async function removeMember(ownerId, memberId) {
    const { rowCount } = await pool.query(
        'DELETE FROM users WHERE id = $1 AND account_owner_id = $2',
        [memberId, ownerId]
    );

    return rowCount > 0;
}

module.exports = { ROLES, listMembers, addMember, removeMember };
