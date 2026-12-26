// Recurring maintenance. Each occurrence of a schedule is stored as an
// ordinary maintenance window, so muting, uptime, SLO and the status page
// need no special handling.
const db = require('../config/db');

// How far ahead occurrences are created.
const HORIZON_DAYS = 14;

// Creates the missing occurrences of active schedules (or of one of them).
// Safe to run repeatedly and concurrently. `generated_through` remembers the
// last local date handled, so a deleted (skipped) occurrence stays deleted.
async function materializeSchedules(scheduleId = null, client = null) {
    const own = client === null;
    const executor = own ? await db.connect() : client;

    try {
        if (own) await executor.query('BEGIN');

        const locked = await executor.query(
            `SELECT id FROM maintenance_schedules
             WHERE cancelled_at IS NULL AND ($1::int IS NULL OR id = $1::int)
             ORDER BY id
             FOR UPDATE`,
            [scheduleId]
        );
        const ids = locked.rows.map((row) => row.id);
        let created = 0;

        if (ids.length) {
            // Dates and times are local to the schedule's zone, so "02:00"
            // stays 02:00 across daylight saving changes. Yesterday is
            // included because its occurrence may still be running.
            const inserted = await executor.query(
                `INSERT INTO maintenance_windows
                    (user_id, monitor_id, host_id, reason, starts_at, ends_at,
                     schedule_id, occurrence_date)
                 SELECT
                    s.user_id, s.monitor_id, s.host_id, s.reason,
                    o.starts_at,
                    o.starts_at + make_interval(mins => s.duration_minutes),
                    s.id, d.day::date
                 FROM maintenance_schedules s
                 CROSS JOIN LATERAL (
                    SELECT (NOW() AT TIME ZONE s.timezone)::date AS today
                 ) t
                 CROSS JOIN LATERAL generate_series(
                    GREATEST(s.generated_through + 1, t.today - 1),
                    t.today + $2::int,
                    INTERVAL '1 day'
                 ) AS d(day)
                 CROSS JOIN LATERAL (
                    SELECT (d.day::date + s.start_time) AT TIME ZONE s.timezone
                        AS starts_at
                 ) o
                 WHERE s.id = ANY($1::int[])
                   AND EXTRACT(DOW FROM d.day)::int = ANY(s.weekdays)
                   AND o.starts_at > s.created_at
                   AND o.starts_at + make_interval(mins => s.duration_minutes)
                       > NOW()
                 ON CONFLICT (schedule_id, occurrence_date) DO NOTHING`,
                [ids, HORIZON_DAYS]
            );
            created = inserted.rowCount;

            await executor.query(
                `UPDATE maintenance_schedules
                 SET generated_through = GREATEST(
                        generated_through,
                        (NOW() AT TIME ZONE timezone)::date + $2::int
                     )
                 WHERE id = ANY($1::int[])`,
                [ids, HORIZON_DAYS]
            );
        }

        if (own) await executor.query('COMMIT');
        return created;
    } catch (error) {
        if (own) await executor.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        if (own) executor.release();
    }
}

module.exports = { HORIZON_DAYS, materializeSchedules };
