const db = require('../config/db');
const { notifyUser } = require('./notification.service');

const intFromEnv = (name, fallback) => {
    const value = Number(process.env[name]);
    return Number.isInteger(value) && value > 0 ? value : fallback;
};

// A message is tried this many times before it is marked as failed.
const MAX_ATTEMPTS = intFromEnv('ALERT_NOTIFY_MAX_ATTEMPTS', 6);
// Wait before the second attempt; it doubles after every failure.
const RETRY_BASE_SECONDS = intFromEnv('ALERT_NOTIFY_RETRY_BASE_SECONDS', 30);
const RETRY_MAX_SECONDS = 15 * 60;
// A claimed message is invisible to other workers for this long. If the
// process dies while sending, the message becomes due again afterwards.
const LEASE_SECONDS = 120;
const BATCH_SIZE = 25;
const MAX_ROUNDS = 5;

function retryDelaySeconds(attempts) {
    return Math.min(
        RETRY_MAX_SECONDS,
        RETRY_BASE_SECONDS * 2 ** Math.max(0, attempts - 1)
    );
}

// Stores one message. Pass the transaction's client so the message is saved
// or discarded together with the alert change that caused it.
// `suppressedReason` records a message that is deliberately not sent.
// `channelIds` limits delivery to those channels (a rule routed to selected
// channels); null means every active channel the user has.
async function enqueueAlertNotification(
    client,
    {
        userId, groupKey, event, suppressedReason = null, channelIds = null,
        alertId = null
    }
) {
    const suppressed = suppressedReason !== null;
    const routed = !suppressed && Array.isArray(channelIds)
        ? channelIds.map(Number)
        : null;

    const result = await client.query(
        `INSERT INTO alert_notification_outbox
            (user_id, group_key, event, status, last_error, finished_at,
             pending_channel_ids, alert_id)
         VALUES ($1, $2, $3::jsonb, $4::varchar, $5::text,
                 CASE WHEN $4::varchar = 'pending' THEN NULL ELSE NOW() END,
                 $6::int[], $7::int)
         RETURNING id`,
        [
            userId,
            groupKey,
            JSON.stringify(event),
            suppressed ? 'suppressed' : 'pending',
            suppressedReason,
            routed,
            alertId
        ]
    );

    return result.rows[0].id;
}

// Takes due messages. A message waits while an older one with the same key is
// still pending, so "recovered" never overtakes the "triggered" it follows.
async function claimDue(limit) {
    const result = await db.query(
        `UPDATE alert_notification_outbox o
         SET attempts = o.attempts + 1,
             next_attempt_at = NOW() + make_interval(secs => $2)
         WHERE o.id IN (
             SELECT n.id
             FROM alert_notification_outbox n
             WHERE n.status = 'pending'
               AND n.next_attempt_at <= NOW()
               AND NOT EXISTS (
                   SELECT 1
                   FROM alert_notification_outbox earlier
                   WHERE earlier.group_key = n.group_key
                     AND earlier.status = 'pending'
                     AND earlier.id < n.id
               )
             ORDER BY n.id
             LIMIT $1
             FOR UPDATE SKIP LOCKED
         )
         RETURNING o.*`,
        [limit, LEASE_SECONDS]
    );

    return result.rows.sort((a, b) => Number(a.id) - Number(b.id));
}

// A batch is claimed at once but sent one message at a time, so the claim is
// renewed just before sending. False means the lease ran out and another
// instance has taken the message since.
async function renewClaim(row) {
    const result = await db.query(
        `UPDATE alert_notification_outbox
         SET next_attempt_at = NOW() + make_interval(secs => $3)
         WHERE id = $1 AND attempts = $2 AND status = 'pending'`,
        [row.id, row.attempts, LEASE_SECONDS]
    );

    return result.rowCount > 0;
}

async function markSent(id) {
    await db.query(
        `UPDATE alert_notification_outbox
         SET status = 'sent', pending_channel_ids = NULL,
             last_error = NULL, finished_at = NOW()
         WHERE id = $1`,
        [id]
    );
}

async function markFailed(row, errorText, failedChannelIds) {
    const giveUp = row.attempts >= MAX_ATTEMPTS;

    await db.query(
        `UPDATE alert_notification_outbox
         SET status = $2::varchar,
             last_error = $3::text,
             pending_channel_ids = $4::int[],
             next_attempt_at = NOW() + make_interval(secs => $5),
             finished_at = CASE WHEN $2::varchar = 'failed' THEN NOW() ELSE NULL END
         WHERE id = $1`,
        [
            row.id,
            giveUp ? 'failed' : 'pending',
            String(errorText).slice(0, 500),
            failedChannelIds,
            retryDelaySeconds(row.attempts)
        ]
    );

    if (giveUp) {
        console.error(
            `Alert notification ${row.id} gave up after ${row.attempts} attempts: ${errorText}`
        );
    }
}

async function deliver(row) {
    const retryChannels = Array.isArray(row.pending_channel_ids)
        ? row.pending_channel_ids
        : null;

    // How to route is stored with the message but is not part of it.
    const { bypassMonitorRouting = false, ...event } = row.event;

    try {
        // First attempt: every active channel. Retries: only the channels
        // that failed last time.
        const outcomes = retryChannels
            ? await notifyUser(
                row.user_id,
                event,
                retryChannels,
                true,
                { throwOnLookupError: true }
            )
            : await notifyUser(
                row.user_id,
                event,
                null,
                bypassMonitorRouting,
                { throwOnLookupError: true }
            );

        if (!Array.isArray(outcomes)) {
            throw new Error('Notification delivery returned an invalid result.');
        }

        if (outcomes.length === 0) {
            throw new Error('No eligible notification channels are configured.');
        }

        const failed = outcomes
            .filter((outcome) => outcome && outcome.ok === false);

        if (failed.length === 0) {
            await markSent(row.id);
            return 'sent';
        }

        await markFailed(
            row,
            failed.map((outcome) => outcome.error || 'delivery failed').join('; '),
            failed.map((outcome) => outcome.channel_id)
        );
        return row.attempts >= MAX_ATTEMPTS ? 'failed' : 'retry';
    } catch (error) {
        await markFailed(row, error.message || 'delivery failed', retryChannels);
        return row.attempts >= MAX_ATTEMPTS ? 'failed' : 'retry';
    }
}

// Delivers everything that is due. Never throws, so it is safe to call from
// metric ingestion and from the scheduler.
async function processAlertNotificationOutbox() {
    const summary = { sent: 0, retry: 0, failed: 0 };

    try {
        // Several rounds: a message can only be claimed once the one before
        // it (same key) is finished.
        for (let round = 0; round < MAX_ROUNDS; round += 1) {
            const rows = await claimDue(BATCH_SIZE);

            if (rows.length === 0) break;

            for (const row of rows) {
                if (!await renewClaim(row)) continue;
                summary[await deliver(row)] += 1;
            }
        }
    } catch (error) {
        console.error('Alert notification outbox failed:', error.message);
    }

    return summary;
}

module.exports = {
    MAX_ATTEMPTS,
    retryDelaySeconds,
    enqueueAlertNotification,
    processAlertNotificationOutbox
};
