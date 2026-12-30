const db = require('../config/db');
const {
    materializeSchedules
} = require('../services/maintenanceSchedule.service');
const {
    scopeError,
    findMissingTarget,
    parseReason
} = require('./maintenanceWindows.controller');

const MAX_SCHEDULES_PER_USER = 50;
const MAX_OCCURRENCE_MINUTES = 24 * 60;
const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/;

// Browsers still report some old zone names that not every PostgreSQL
// installation knows.
const ZONE_ALIASES = {
    'Asia/Calcutta': 'Asia/Kolkata',
    'Asia/Katmandu': 'Asia/Kathmandu',
    'Asia/Rangoon': 'Asia/Yangon',
    'Asia/Saigon': 'Asia/Ho_Chi_Minh',
    'Europe/Kiev': 'Europe/Kyiv',
    'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
    'America/Godthab': 'America/Nuuk',
    'Atlantic/Faeroe': 'Atlantic/Faroe',
    'Pacific/Enderbury': 'Pacific/Kanton'
};

// The name PostgreSQL knows for a time zone, or null.
async function resolveTimeZone(value) {
    if (typeof value !== 'string' || value.length > 64) return null;

    const names = [value, ZONE_ALIASES[value]].filter(Boolean);
    const found = await db.query(
        'SELECT name FROM pg_timezone_names WHERE name = ANY($1::text[])',
        [names]
    );
    const known = new Set(found.rows.map((row) => row.name));

    return names.find((name) => known.has(name)) ?? null;
}

const SCHEDULE_SELECT = `
    SELECT
        s.id,
        s.monitor_id,
        m.name AS monitor_name,
        s.host_id,
        h.name AS host_name,
        s.reason,
        s.weekdays,
        to_char(s.start_time, 'HH24:MI') AS start_time,
        s.duration_minutes,
        s.timezone,
        s.created_at,
        (
            SELECT MIN(w.starts_at) FROM maintenance_windows w
            WHERE w.schedule_id = s.id AND w.starts_at > NOW()
        ) AS next_starts_at
    FROM maintenance_schedules s
    LEFT JOIN monitors m ON m.id = s.monitor_id
    LEFT JOIN hosts h ON h.id = s.host_id`;

const createSchedule = async (req, res) => {
    const body = req.body || {};
    const { weekdays, start_time, duration_minutes, timezone } = body;
    const monitorId = body.monitor_id ?? null;
    const hostId = body.host_id ?? null;
    const reason = parseReason(body.reason ?? null);
    const fail = (message) => res.status(400).json({ message });

    const invalidScope = scopeError(monitorId, hostId);
    if (invalidScope) return fail(invalidScope);

    if (!reason.ok) {
        return fail('reason must be a string of at most 200 characters');
    }
    if (
        !Array.isArray(weekdays) ||
        weekdays.length === 0 ||
        new Set(weekdays).size !== weekdays.length ||
        !weekdays.every((day) => Number.isInteger(day) && day >= 0 && day <= 6)
    ) {
        return fail('weekdays must list unique days from 0 (Sunday) to 6');
    }
    if (typeof start_time !== 'string' || !TIME_OF_DAY.test(start_time)) {
        return fail('start_time must be HH:MM (24-hour)');
    }
    if (
        !Number.isInteger(duration_minutes) ||
        duration_minutes < 1 ||
        duration_minutes > MAX_OCCURRENCE_MINUTES
    ) {
        return fail('A recurring window can last from 1 to 1440 minutes');
    }

    let client;

    try {
        const zone = await resolveTimeZone(timezone);
        if (!zone) return fail('timezone must be a known time zone, such as Asia/Kolkata');

        const missing = await findMissingTarget(
            db, { monitorId, hostId }, req.user.id
        );
        if (missing) {
            return res.status(404).json({ message: `${missing} not found` });
        }

        client = await db.connect();
        await client.query('BEGIN');
        // Makes parallel requests respect the limit.
        await client.query(
            'SELECT pg_advisory_xact_lock(7004, $1::int)', [req.user.id]
        );

        const count = await client.query(
            `SELECT COUNT(*)::int AS total FROM maintenance_schedules
             WHERE user_id = $1 AND cancelled_at IS NULL`,
            [req.user.id]
        );
        if (count.rows[0].total >= MAX_SCHEDULES_PER_USER) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                message: `Maximum of ${MAX_SCHEDULES_PER_USER} recurring windows reached`
            });
        }

        const inserted = await client.query(
            `INSERT INTO maintenance_schedules
                (user_id, monitor_id, host_id, reason, weekdays, start_time,
                 duration_minutes, timezone)
             VALUES ($1, $2, $3, $4, $5::smallint[], $6::time, $7, $8)
             RETURNING id`,
            [
                req.user.id, monitorId, hostId, reason.value,
                [...weekdays].sort((a, b) => a - b), start_time,
                duration_minutes, zone
            ]
        );
        const { id } = inserted.rows[0];

        await materializeSchedules(id, client);
        const created = await client.query(
            `${SCHEDULE_SELECT} WHERE s.id = $1`, [id]
        );

        await client.query('COMMIT');
        return res.status(201).json(created.rows[0]);
    } catch (error) {
        if (client) await client.query('ROLLBACK').catch(() => {});
        console.error('Create maintenance schedule failed:', error);
        return res.status(500).json({
            message: 'Failed to create recurring window'
        });
    } finally {
        client?.release();
    }
};

const listSchedules = async (req, res) => {
    try {
        const result = await db.query(
            `${SCHEDULE_SELECT}
             WHERE s.user_id = $1 AND s.cancelled_at IS NULL
             ORDER BY s.created_at DESC, s.id DESC`,
            [req.user.id]
        );
        return res.json(result.rows);
    } catch (error) {
        console.error('List maintenance schedules failed:', error);
        return res.status(500).json({
            message: 'Failed to fetch recurring windows'
        });
    }
};

// Stops a schedule: future occurrences are removed, while active and past
// ones stay as history (an active one can still be ended with "End now").
const cancelSchedule = async (req, res) => {
    const id = Number(req.params.id);

    if (!/^\d+$/.test(req.params.id) || !Number.isSafeInteger(id) || id <= 0 || id > 2147483647) {
        return res.status(400).json({ message: 'Invalid recurring window ID' });
    }

    let client;

    try {
        client = await db.connect();
        await client.query('BEGIN');

        const cancelled = await client.query(
            `UPDATE maintenance_schedules SET cancelled_at = NOW()
             WHERE id = $1 AND user_id = $2 AND cancelled_at IS NULL
             RETURNING id`,
            [id, req.user.id]
        );
        if (!cancelled.rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ message: 'Recurring window not found' });
        }

        await client.query(
            `DELETE FROM maintenance_windows
             WHERE schedule_id = $1 AND starts_at > NOW()`,
            [id]
        );
        await client.query('COMMIT');
        return res.json({ message: 'Recurring window stopped' });
    } catch (error) {
        if (client) await client.query('ROLLBACK').catch(() => {});
        console.error('Stop maintenance schedule failed:', error);
        return res.status(500).json({
            message: 'Failed to stop recurring window'
        });
    } finally {
        client?.release();
    }
};

module.exports = { createSchedule, listSchedules, cancelSchedule };
