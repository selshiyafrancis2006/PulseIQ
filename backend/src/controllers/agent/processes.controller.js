const {
    evaluateWatchedProcesses,
    getWatchedNames
} = require('../../services/processAlerting.service');
const { broadcastProcesses } = require('../../services/websocket.service');
const {
    sanitizeProcesses,
    sanitizeProcessEvents,
    sanitizeWatched,
    sanitizeSnapshotMeta,
    resolveCollectedAt,
    saveHostProcesses
} = require('../../services/hostProcesses.service');

// Latest process snapshot of this host. Replaces the previous one; a late
// retry of an older snapshot is accepted but ignored.
async function receiveProcesses(req, res) {
    try {
        const body = req.body;

        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return res.status(400).json({ error: 'Invalid processes payload' });
        }

        if (!Array.isArray(body.processes)) {
            return res.status(400).json({ error: 'processes must be an array' });
        }

        const processes = sanitizeProcesses(body.processes);

        const collectedAt = resolveCollectedAt(body.collected_at);
        const events = sanitizeProcessEvents(body.process_events);
        const stored = await saveHostProcesses(
            req.agentHost.id,
            collectedAt,
            processes,
            sanitizeSnapshotMeta(body, processes),
            events
        );

        if (stored) {
            // Evaluate watched-process rules only after the snapshot commits.
            try {
                const watched = sanitizeWatched(body);

                await evaluateWatchedProcesses(req.agentHost.id, processes, {
                    watched: watched.processes,
                    watchedNames: watched.names,
                    events,
                    intervalMs: sanitizeSnapshotMeta(body, processes).intervalMs
                });
            } catch (err) {
                console.error('Failed to evaluate watched process rules:', err);
            }

            // The snapshot is saved; a failed notice must not fail the request.
            try {
                broadcastProcesses({
                    host_id: req.agentHost.id,
                    collected_at: collectedAt.toISOString()
                });
            } catch (err) {
                console.error('Failed to announce new processes:', err);
            }
        }

        // Tells the agent which names to report even when they are not busy.
        let watchNames;

        try {
            watchNames = await getWatchedNames(req.agentHost.id);
        } catch (err) {
            console.error('Failed to read watched process names:', err);
        }

        return res.status(stored ? 201 : 200).json({
            host_id: req.agentHost.id,
            count: processes.length,
            stored,
            watch_names: watchNames
        });
    } catch (err) {
        console.error('Failed to save host processes:', err);
        return res.status(500).json({ error: 'Failed to save processes' });
    }
}

module.exports = { receiveProcesses };
