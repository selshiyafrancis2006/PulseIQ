const db = require('../config/db');
const {
    inTransaction,
    queueMonitorNotification,
    deliverNow
} = require('./monitorNotification.service');

function queueEscalation(client, monitor, stage, downForSeconds, result) {
    const channelIds = stage.routing_mode === 'SELECTED'
        ? stage.channel_ids
        : null;

    return queueMonitorNotification(
        client,
        monitor,
        {
            type: 'ESCALATION',
            escalationStage: stage.stage_number,
            downForSeconds,
            responseTimeMs: result.responseTime ?? null,
            statusCode: result.statusCode ?? null,
            errorType: result.errorType ?? null,
            errorMessage: result.errorMessage ?? null,
            message: `Service remains down after ${stage.delay_minutes} minutes`,
            monitor: {
                id: monitor.id,
                name: monitor.name,
                url: monitor.url
            },
            occurredAt: new Date().toISOString()
        },
        { stream: 'escalation', channelIds, bypassMonitorRouting: true }
    );
}

// Seconds of maintenance for monitor $1 between `since` and now.
// Overlapping windows are merged so no second is counted twice.
// `since` is a column name from this file, never user input.
function maintenanceSecondsSql(since) {
    return `COALESCE((
        SELECT SUM(EXTRACT(EPOCH FROM (upper(period) - lower(period))))
        FROM unnest((
            SELECT range_agg(tstzrange(
                GREATEST(w.starts_at, ${since}),
                LEAST(w.ends_at, NOW())
            ))
            FROM maintenance_windows w
            JOIN monitors m
              ON m.user_id = w.user_id
             AND w.host_id IS NULL AND (w.monitor_id IS NULL OR w.monitor_id = m.id)
            WHERE m.id = $1
              AND w.starts_at < NOW()
              AND w.ends_at > ${since}
        )) AS period
    ), 0)`;
}

async function processEscalation(monitor, result, isFlapping) {
    if (!monitor.user_id) return;

    // Recovery ends the outage and resets the complete escalation clock.
    if (result.status !== 'DOWN') {
        await db.query(
            `UPDATE monitor_alert_state
             SET outage_started_at = NULL,
                 escalation_stage = 0,
                 escalation_paused_at = NULL,
                 escalation_paused_seconds = 0,
                 updated_at = NOW()
             WHERE monitor_id = $1`,
            [monitor.id]
        );
        return;
    }

    // Start the outage clock if this is the first observed DOWN check.
    await db.query(
        `UPDATE monitor_alert_state
         SET outage_started_at = COALESCE(outage_started_at, NOW()),
             escalation_stage = CASE
                 WHEN outage_started_at IS NULL THEN 0
                 ELSE escalation_stage
             END,
             updated_at = NOW()
         WHERE monitor_id = $1`,
        [monitor.id]
    );

    if (isFlapping) {
        // Pause once. Repeated flapping checks must not reset the pause time.
        await db.query(
            `UPDATE monitor_alert_state
             SET escalation_paused_at = COALESCE(escalation_paused_at, NOW()),
                 updated_at = NOW()
             WHERE monitor_id = $1`,
            [monitor.id]
        );
        return;
    }

    // Resume the clock by adding the paused duration to the accumulated total.
    // Maintenance inside the pause is left out here because it is subtracted
    // from the whole outage below.
    await db.query(
        `UPDATE monitor_alert_state AS s
         SET escalation_paused_seconds = escalation_paused_seconds +
                 CASE
                     WHEN escalation_paused_at IS NULL THEN 0
                     ELSE GREATEST(
                         0,
                         FLOOR(
                             EXTRACT(EPOCH FROM (NOW() - escalation_paused_at))
                             - ${maintenanceSecondsSql('s.escalation_paused_at')}
                         )
                     )::int
                 END,
             escalation_paused_at = NULL,
             updated_at = NOW()
         WHERE monitor_id = $1
           AND escalation_paused_at IS NOT NULL`,
        [monitor.id]
    );

    const elapsedResult = await db.query(
        `SELECT GREATEST(
                    0,
                    FLOOR(
                        EXTRACT(EPOCH FROM (NOW() - outage_started_at))
                        - escalation_paused_seconds
                        - ${maintenanceSecondsSql('s.outage_started_at')}
                    )
                )::int AS active_outage_seconds,
                escalation_stage
         FROM monitor_alert_state s
         WHERE monitor_id = $1`,
        [monitor.id]
    );

    const state = elapsedResult.rows[0];
    if (!state || state.active_outage_seconds == null) return;

    const stagesResult = await db.query(
        `SELECT
             stages.stage_number,
             stages.delay_minutes,
             stages.routing_mode,
             COALESCE(
                 ARRAY_AGG(stage_channels.channel_id)
                     FILTER (WHERE stage_channels.channel_id IS NOT NULL),
                 ARRAY[]::INTEGER[]
             ) AS channel_ids
         FROM monitor_escalation_stages stages
         LEFT JOIN monitor_escalation_stage_channels stage_channels
             ON stage_channels.stage_id = stages.id
         WHERE stages.monitor_id = $1
         GROUP BY stages.id
         ORDER BY stages.stage_number`,
        [monitor.id]
    );

    const dueStages = stagesResult.rows.filter((stage) =>
        stage.stage_number > state.escalation_stage &&
        stage.delay_minutes * 60 <= state.active_outage_seconds
    );

    for (const stage of dueStages) {
        // Progress and the message are saved together.
        await inTransaction(async (client) => {
            const advanced = await client.query(
                `UPDATE monitor_alert_state
                 SET escalation_stage = $2,
                     updated_at = NOW()
                 WHERE monitor_id = $1
                   AND escalation_stage < $2
                   AND escalation_paused_at IS NULL
                 RETURNING escalation_stage`,
                [monitor.id, stage.stage_number]
            );

            if (!advanced.rows.length) return;

            await queueEscalation(
                client,
                monitor,
                stage,
                state.active_outage_seconds,
                result
            );
        });
    }

    if (dueStages.length) deliverNow();
}

module.exports = { processEscalation };
