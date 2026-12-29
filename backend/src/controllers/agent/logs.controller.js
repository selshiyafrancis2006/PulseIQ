const { MAX_BATCH: MAX_LOG_BATCH, ingestLogs } = require('../../services/logIngestion.service');

// Batched log ingestion. The host and its owner come from the API key.
async function receiveLogs(req, res) {
    const logs = req.body?.logs;

    if (!Array.isArray(logs) || logs.length === 0 || logs.length > MAX_LOG_BATCH) {
        return res.status(400).json({
            error: `logs must be an array of 1 to ${MAX_LOG_BATCH} events`
        });
    }

    try {
        const result = await ingestLogs(req.agentHost.id, logs);

        return res.status(result.rejected === logs.length ? 400 : 202).json(result);
    } catch (error) {
        console.error('Log ingestion failed:', error);
        return res.status(500).json({ error: 'Failed to store logs' });
    }
}

module.exports = { receiveLogs };
