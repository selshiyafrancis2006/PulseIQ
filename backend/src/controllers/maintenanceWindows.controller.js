const db = require('../config/db');

const MAX_DURATION_MINUTES = 30 * 24 * 60;
const MAX_DURATION_MS = MAX_DURATION_MINUTES * 60 * 1000;
const MAX_START_AHEAD_MS = 365 * 24 * 60 * 60 * 1000;
const STATES = ['active', 'upcoming', 'ended'];
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;
const MAX_PAGE = 100000;

// ISO 8601 date-time with an explicit zone (Z or an offset). Without one,
// the meaning would depend on the server's local time.
const ISO_DATE_TIME =
    /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/;

const DATE_HINT = 'must be an ISO date-time with a time zone, such as 2027-01-31T14:00:00Z';

// SQL conditions matching the state computed in WINDOW_SELECT, and the most
// useful order for each list.
const STATE_FILTERS = {
    active: 'w.starts_at <= NOW() AND w.ends_at > NOW()',
    upcoming: 'w.starts_at > NOW()',
    ended: 'w.ends_at <= NOW()'
};

const STATE_ORDERS = {
    active: 'w.ends_at ASC, w.id ASC',
    upcoming: 'w.starts_at ASC, w.id ASC',
    ended: 'w.ends_at DESC, w.id DESC'
};

function validateId(value) {
    return /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) &&
        Number(value) > 0 && Number(value) <= 2147483647;
}

function parseDate(value) {
    if (typeof value !== 'string') return null;

    const match = ISO_DATE_TIME.exec(value);
    if (!match) return null;

    // Date() silently rolls 30 February over into March; reject it instead.
    const [, year, month, day] = match.map(Number);
    const calendar = new Date(Date.UTC(year, month - 1, day));
    if (calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) {
        return null;
    }

    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

// State is computed by the database clock so it always matches the
// clock the uptime job uses when it flags results.
const WINDOW_SELECT = `
    SELECT
        w.id,
        w.monitor_id,
        m.name AS monitor_name,
        w.host_id,
        h.name AS host_name,
        w.schedule_id,
        w.reason,
        w.starts_at,
        w.ends_at,
        w.created_at,
        w.updated_at,
        w.ended_early_at,
        w.scheduled_ends_at,
        u.email AS ended_by_email,
        CASE
            WHEN NOW() < w.starts_at THEN 'upcoming'
            WHEN NOW() < w.ends_at THEN 'active'
            ELSE 'ended'
        END AS state
    FROM maintenance_windows w
    LEFT JOIN monitors m ON m.id = w.monitor_id
    LEFT JOIN hosts h ON h.id = w.host_id
    LEFT JOIN users u ON u.id = w.ended_by`;

// undefined leaves the field to the caller; null or blank clears it.
function parseReason(reason) {
    if (reason === null) return { ok: true, value: null };
    if (typeof reason !== 'string' || reason.trim().length > 200) {
        return { ok: false };
    }
    return { ok: true, value: reason.trim() || null };
}

const isId = (value) => Number.isInteger(value) && value > 0;

// The shape of the scope fields. At most one of them may be set.
function scopeError(monitorId, hostId) {
    if (monitorId !== null && !isId(monitorId)) {
        return 'monitor_id must be a positive integer or null';
    }
    if (hostId !== null && !isId(hostId)) {
        return 'host_id must be a positive integer or null';
    }
    if (monitorId !== null && hostId !== null) {
        return 'Choose a monitor or a host, not both';
    }
    return null;
}

// Returns 'Monitor' or 'Host' when the caller does not own the target.
async function findMissingTarget(executor, { monitorId, hostId }, userId) {
    for (const [id, table, label] of [
        [monitorId, 'monitors', 'Monitor'],
        [hostId, 'hosts', 'Host']
    ]) {
        if (id === null) continue;

        const owned = await executor.query(
            `SELECT id FROM ${table} WHERE id = $1 AND user_id = $2`,
            [id, userId]
        );
        if (!owned.rows.length) return label;
    }
    return null;
}

const createWindow = async (req, res) => {
    try {
        const body = req.body || {};
        const {
            monitor_id,
            reason,
            starts_at,
            ends_at,
            duration_minutes
        } = body;

        // Scope: one monitor or host the caller owns, or neither for all.
        const monitorId = monitor_id ?? null;
        const hostId = body.host_id ?? null;
        const invalidScope = scopeError(monitorId, hostId);

        if (invalidScope) {
            return res.status(400).json({ message: invalidScope });
        }

        const missing = await findMissingTarget(
            db, { monitorId, hostId }, req.user.id
        );

        if (missing) {
            return res.status(404).json({ message: `${missing} not found` });
        }

        let cleanReason = null;

        if (reason !== undefined) {
            const parsedReason = parseReason(reason);

            if (!parsedReason.ok) {
                return res.status(400).json({
                    message: 'reason must be a string of at most 200 characters'
                });
            }
            cleanReason = parsedReason.value;
        }

        const nowMs = Date.now();

        // When starts_at is omitted the window starts "now" by the
        // database clock (see the INSERT below).
        let start = null;

        if (starts_at !== undefined && starts_at !== null) {
            start = parseDate(starts_at);

            if (!start) {
                return res.status(400).json({
                    message: `starts_at ${DATE_HINT}`
                });
            }

            if (start.getTime() > nowMs + MAX_START_AHEAD_MS) {
                return res.status(400).json({
                    message: 'starts_at can be at most one year ahead'
                });
            }
        }

        const hasEnd = ends_at !== undefined && ends_at !== null;
        const hasDuration =
            duration_minutes !== undefined && duration_minutes !== null;

        if (hasEnd === hasDuration) {
            return res.status(400).json({
                message: 'Provide exactly one of ends_at or duration_minutes'
            });
        }

        let end = null;
        let duration = null;

        if (hasDuration) {
            if (
                !Number.isInteger(duration_minutes) ||
                duration_minutes < 1 ||
                duration_minutes > MAX_DURATION_MINUTES
            ) {
                return res.status(400).json({
                    message: 'duration_minutes must be an integer between 1 and 43200'
                });
            }
            duration = duration_minutes;
        } else {
            end = parseDate(ends_at);

            if (!end) {
                return res.status(400).json({
                    message: `ends_at ${DATE_HINT}`
                });
            }

            const effectiveStartMs = start ? start.getTime() : nowMs;

            if (end.getTime() <= effectiveStartMs) {
                return res.status(400).json({
                    message: 'ends_at must be after starts_at'
                });
            }

            if (end.getTime() - effectiveStartMs > MAX_DURATION_MS) {
                return res.status(400).json({
                    message: 'A maintenance window can last at most 30 days'
                });
            }

            if (end.getTime() <= nowMs) {
                return res.status(400).json({
                    message: 'The window must end in the future'
                });
            }
        }

        const inserted = await db.query(
            `INSERT INTO maintenance_windows
                (user_id, monitor_id, host_id, reason, starts_at, ends_at)
             SELECT
                $1::int,
                $2::int,
                $7::int,
                $3::varchar,
                s.starts_at,
                COALESCE(
                    $5::timestamptz,
                    s.starts_at + ($6::int * INTERVAL '1 minute')
                )
             FROM (
                SELECT COALESCE($4::timestamptz, NOW()) AS starts_at
             ) s
             RETURNING id`,
            [
                req.user.id,
                monitorId,
                cleanReason,
                start ? start.toISOString() : null,
                end ? end.toISOString() : null,
                duration,
                hostId
            ]
        );

        const created = await db.query(
            `${WINDOW_SELECT} WHERE w.id = $1`,
            [inserted.rows[0].id]
        );

        res.status(201).json(created.rows[0]);
    } catch (error) {
        // CHECK (ends_at > starts_at) violated.
        if (error.code === '23514') {
            return res.status(400).json({
                message: 'ends_at must be after starts_at'
            });
        }

        console.error('Create maintenance window failed:', error);
        res.status(500).json({
            message: 'Failed to create maintenance window'
        });
    }
};

// Returns a positive integer no larger than max, the fallback when the
// parameter is absent, or null when it is invalid.
function parsePageParam(value, fallback, max) {
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
    const number = Number(value);
    return number >= 1 && number <= max ? number : null;
}

const listWindows = async (req, res) => {
    try {
        const { state } = req.query;

        if (state !== undefined && !STATES.includes(state)) {
            return res.status(400).json({
                message: `state must be one of: ${STATES.join(', ')}`
            });
        }

        const page = parsePageParam(req.query.page, 1, MAX_PAGE);
        const limit = parsePageParam(
            req.query.limit, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE
        );

        if (page === null || limit === null) {
            return res.status(400).json({
                message: `page must be between 1 and ${MAX_PAGE}, and limit between 1 and ${MAX_PAGE_SIZE}`
            });
        }

        // Counted over every window, not just the returned page.
        const countResult = await db.query(
            `SELECT
                ${STATES.map((name) =>
                    `COUNT(*) FILTER (WHERE ${STATE_FILTERS[name]})::int AS ${name}`
                ).join(', ')}
             FROM maintenance_windows w
             WHERE w.user_id = $1`,
            [req.user.id]
        );
        const counts = countResult.rows[0];

        const filter = state ? `AND ${STATE_FILTERS[state]}` : '';
        const order = state ? STATE_ORDERS[state] : 'w.starts_at DESC, w.id DESC';

        const result = await db.query(
            `${WINDOW_SELECT}
             WHERE w.user_id = $1 ${filter}
             ORDER BY ${order}
             LIMIT $2 OFFSET $3`,
            [req.user.id, limit, (page - 1) * limit]
        );

        res.json({
            items: result.rows,
            total: state
                ? counts[state]
                : counts.active + counts.upcoming + counts.ended,
            page,
            limit,
            counts
        });
    } catch (error) {
        console.error('List maintenance windows failed:', error);
        res.status(500).json({
            message: 'Failed to fetch maintenance windows'
        });
    }
};

// Works out the new values for an edit. Returns { error, status } or the row
// values to store. `current` is the locked row, `now` the database time.
function planUpdate(current, body, now) {
    const fail = (error) => ({ status: 400, error });
    const next = {
        monitorId: current.monitor_id,
        hostId: current.host_id,
        reason: current.reason,
        startsAt: current.starts_at,
        endsAt: current.ends_at
    };

    if (current.ends_at <= now) {
        return fail('This window has already ended and cannot be edited');
    }

    const active = current.starts_at <= now;

    if (body.reason !== undefined) {
        const parsed = parseReason(body.reason);
        if (!parsed.ok) {
            return fail('reason must be a string of at most 200 characters');
        }
        next.reason = parsed.value;
    }

    if (body.monitor_id !== undefined || body.host_id !== undefined) {
        // Naming one kind of target replaces the other.
        const monitorId = body.monitor_id !== undefined
            ? body.monitor_id
            : (body.host_id === null ? current.monitor_id : null);
        const hostId = body.host_id !== undefined
            ? body.host_id
            : (body.monitor_id === null ? current.host_id : null);
        const invalidScope = scopeError(monitorId, hostId);

        if (invalidScope) return fail(invalidScope);

        if (monitorId !== current.monitor_id || hostId !== current.host_id) {
            // Changing what an active window covers would rewrite history.
            if (active) {
                return fail('An active window cannot change what it applies to');
            }
            next.monitorId = monitorId;
            next.hostId = hostId;
        }
    }

    let startChanged = false;

    if (body.starts_at !== undefined) {
        const start = parseDate(body.starts_at);
        if (!start) return fail(`starts_at ${DATE_HINT}`);

        startChanged = start.getTime() !== current.starts_at.getTime();

        if (startChanged) {
            if (active) {
                return fail('An active window cannot change its start time');
            }
            if (start <= now) return fail('starts_at must be in the future');
            if (start.getTime() > now.getTime() + MAX_START_AHEAD_MS) {
                return fail('starts_at can be at most one year ahead');
            }
            next.startsAt = start;
        }
    }

    let endChanged = false;

    if (body.ends_at !== undefined) {
        const end = parseDate(body.ends_at);
        if (!end) return fail(`ends_at ${DATE_HINT}`);

        endChanged = end.getTime() !== current.ends_at.getTime();

        if (endChanged) {
            // Finishing sooner goes through "End now", which records who did it.
            if (active && end < current.ends_at) {
                return fail('An active window can only be extended; use End now to finish it');
            }
            next.endsAt = end;
        }
    }

    if (startChanged || endChanged) {
        if (next.endsAt <= next.startsAt) {
            return fail('ends_at must be after starts_at');
        }
        if (next.endsAt - next.startsAt > MAX_DURATION_MS) {
            return fail('A maintenance window can last at most 30 days');
        }
        if (next.endsAt <= now) {
            return fail('The window must end in the future');
        }
    }

    return { next, startChanged, endChanged };
}

// Edits an upcoming window, or extends an active one.
const updateWindow = async (req, res) => {
    const { id } = req.params;
    if (!validateId(id)) {
        return res.status(400).json({ message: 'Invalid maintenance window ID' });
    }

    const body = req.body || {};
    const editable = ['monitor_id', 'host_id', 'reason', 'starts_at', 'ends_at'];

    if (!editable.some((field) => body[field] !== undefined)) {
        return res.status(400).json({
            message: `Provide at least one of: ${editable.join(', ')}`
        });
    }

    let client;

    try {
        client = await db.connect();
        await client.query('BEGIN');

        // Lock first, then read the clock: after waiting for a concurrent
        // "End now", the state must be judged at the current time.
        const found = await client.query(
            `SELECT monitor_id, host_id, reason, starts_at, ends_at
             FROM maintenance_windows
             WHERE id = $1 AND user_id = $2
             FOR UPDATE`,
            [Number(id), req.user.id]
        );

        if (!found.rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({
                message: 'Maintenance window not found'
            });
        }

        const clock = await client.query('SELECT clock_timestamp() AS now');
        const plan = planUpdate(found.rows[0], body, clock.rows[0].now);

        if (plan.error) {
            await client.query('ROLLBACK');
            return res.status(plan.status).json({ message: plan.error });
        }

        const { next, startChanged, endChanged } = plan;

        const missing = await findMissingTarget(client, next, req.user.id);

        if (missing) {
            await client.query('ROLLBACK');
            return res.status(404).json({ message: `${missing} not found` });
        }

        // Unchanged times are left in SQL so microseconds are not lost.
        await client.query(
            `UPDATE maintenance_windows
             SET monitor_id = $2,
                 reason = $3,
                 starts_at = COALESCE($4::timestamptz, starts_at),
                 ends_at = COALESCE($5::timestamptz, ends_at),
                 host_id = $6,
                 updated_at = NOW()
             WHERE id = $1`,
            [
                Number(id),
                next.monitorId,
                next.reason,
                startChanged ? next.startsAt.toISOString() : null,
                endChanged ? next.endsAt.toISOString() : null,
                next.hostId
            ]
        );

        const updated = await client.query(
            `${WINDOW_SELECT} WHERE w.id = $1`,
            [Number(id)]
        );

        await client.query('COMMIT');
        res.json(updated.rows[0]);
    } catch (error) {
        if (client) await client.query('ROLLBACK').catch(() => {});
        console.error('Update maintenance window failed:', error);
        res.status(500).json({
            message: 'Failed to update maintenance window'
        });
    } finally {
        client?.release();
    }
};

// Explains why a conditional update or delete matched no row.
async function findState(id, userId) {
    const found = await db.query(
        `${WINDOW_SELECT} WHERE w.id = $1 AND w.user_id = $2`,
        [id, userId]
    );
    return found.rows[0]?.state ?? null;
}

// Ends an active window right now ("unmute") and records who did it.
const endWindow = async (req, res) => {
    const { id } = req.params;
    if (!validateId(id)) {
        return res.status(400).json({ message: 'Invalid maintenance window ID' });
    }

    try {
        // One conditional update, so two requests cannot both end the window.
        const ended = await db.query(
            `UPDATE maintenance_windows
             SET scheduled_ends_at = ends_at,
                 starts_at = LEAST(starts_at, NOW() - INTERVAL '1 microsecond'),
                 ends_at = NOW(),
                 ended_early_at = NOW(),
                 ended_by = $2,
                 updated_at = NOW()
             WHERE id = $1
               AND user_id = $2
               AND ended_early_at IS NULL
               AND starts_at <= NOW()
               AND ends_at > NOW()
             RETURNING id`,
            [Number(id), req.user.id]
        );

        if (!ended.rows.length) {
            const state = await findState(Number(id), req.user.id);

            if (!state) {
                return res.status(404).json({
                    message: 'Maintenance window not found'
                });
            }

            return res.status(400).json({
                message: state === 'upcoming'
                    ? 'This window has not started yet; delete it instead'
                    : 'This window has already ended'
            });
        }

        const updated = await db.query(
            `${WINDOW_SELECT} WHERE w.id = $1`,
            [Number(id)]
        );

        res.json(updated.rows[0]);
    } catch (error) {
        console.error('End maintenance window failed:', error);
        res.status(500).json({
            message: 'Failed to end maintenance window'
        });
    }
};

// Only windows that have not started can be deleted. Active and ended ones
// are history that uptime and SLO figures depend on.
const deleteWindow = async (req, res) => {
    const { id } = req.params;
    if (!validateId(id)) {
        return res.status(400).json({ message: 'Invalid maintenance window ID' });
    }

    try {
        const result = await db.query(
            `DELETE FROM maintenance_windows
             WHERE id = $1 AND user_id = $2 AND starts_at > NOW()
             RETURNING id`,
            [Number(id), req.user.id]
        );

        if (!result.rows.length) {
            const state = await findState(Number(id), req.user.id);

            if (!state) {
                return res.status(404).json({
                    message: 'Maintenance window not found'
                });
            }

            return res.status(400).json({
                message: state === 'active'
                    ? 'An active window cannot be deleted; use End now instead'
                    : 'Ended windows are kept as history and cannot be deleted'
            });
        }

        res.json({ message: 'Maintenance window deleted' });
    } catch (error) {
        console.error('Delete maintenance window failed:', error);
        res.status(500).json({
            message: 'Failed to delete maintenance window'
        });
    }
};

module.exports = {
    createWindow,
    listWindows,
    updateWindow,
    endWindow,
    deleteWindow,
    scopeError,
    findMissingTarget,
    parseReason
};
