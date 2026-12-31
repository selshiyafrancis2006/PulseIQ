const express = require('express');
const { getHostProcesses, getHostProcessHistory, getHostProcessSparklines, getHostProcessEvents } = require('../services/hostProcesses.service');
const { generateApiKey, hashApiKey } = require('../utils/apiKey');
const { recordChange } = require('../services/configHistory.service');
const { idParam } = require('../middleware/inputGuard.middleware');
const router = express.Router();
router.param('id', idParam('Host not found', 404));
const pool = require('../config/db');
const { OFFLINE_THRESHOLD_SECONDS, statusSql } = require('../utils/hostStatus');
const { INGESTED_METRIC_NAMES } = require('../config/metricRegistry');

// Latest-sample columns for the host detail endpoint, from the metric registry.
const LATEST_METRIC_SELECT = INGESTED_METRIC_NAMES.map(name => `m.${name}`).join(',\n                ');
const LATEST_METRIC_COLUMNS = INGESTED_METRIC_NAMES.join(', ');

const MAX_HOST_NAME_LENGTH = 255;
const MAX_TAGS_PER_HOST = 20;
const MAX_TAG_LENGTH = 64;

function validateHostName(name) {
    if (typeof name !== 'string') {
        return 'Host name is required';
    }

    const trimmedName = name.trim();

    if (!trimmedName) {
        return 'Host name is required';
    }

    if (trimmedName.length > MAX_HOST_NAME_LENGTH) {
        return 'Host name must be 255 characters or fewer';
    }

    if (/[\u0000-\u001F\u007F]/.test(trimmedName)) {
        return 'Host name cannot contain control characters';
    }

    return null;
}

function normalizeTags(rawTags) {
    if (rawTags === undefined || rawTags === null || rawTags === '') {
        return { tags: [] };
    }

    const list = Array.isArray(rawTags)
        ? rawTags
        : typeof rawTags === 'string'
            ? rawTags.split(',')
            : null;

    if (!list) {
        return { error: 'Tags must be a list or comma-separated string' };
    }

    if (list.some(tag => typeof tag !== 'string')) {
        return { error: 'Each tag must be a string' };
    }

    const cleaned = list
        .map(tag => tag.trim())
        .filter(tag => tag.length > 0);

    const uniqueTags = [...new Set(cleaned)];

    if (uniqueTags.length > MAX_TAGS_PER_HOST) {
        return { error: `A host can have at most ${MAX_TAGS_PER_HOST} tags` };
    }

    if (uniqueTags.some(tag => tag.length > MAX_TAG_LENGTH)) {
        return { error: `Each tag must be ${MAX_TAG_LENGTH} characters or fewer` };
    }

    if (uniqueTags.some(tag => /[\u0000-\u001F\u007F]/.test(tag))) {
        return { error: 'Tags cannot contain control characters' };
    }

    return { tags: uniqueTags };
}


router.get('/', async (req, res) => {

    try {

        const { tag } = req.query;

        const result = await pool.query(
            `SELECT
    h.id,
    h.name,
    h.tags,
    h.last_seen_at,
    h.created_at,
    ${statusSql('h', 3)} AS status,
    m.cpu_usage,
    m.memory_usage,
    m.disk_usage
 FROM hosts h
 LEFT JOIN LATERAL (
    SELECT cpu_usage, memory_usage, disk_usage
    FROM metrics
    WHERE host_id = h.id
    ORDER BY timestamp DESC
    LIMIT 1
 ) m ON true
 WHERE h.user_id = $1
   AND ($2::text IS NULL OR h.tags @> ARRAY[$2::text])
 ORDER BY h.name ASC`,
            [req.user.id, tag || null, OFFLINE_THRESHOLD_SECONDS]
        );

        res.json(result.rows);

    } catch (err) {

        console.error('Failed to fetch hosts:', err);

        res.status(500).json({
            error: 'Failed to fetch hosts'
        });

    }

});

router.get('/:id/processes/sparklines', async (req, res) => {
    try {
        const id = Number(req.params.id);

        if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647) {
            return res.status(404).json({ error: 'Host not found' });
        }

        const range = req.query.range ?? '1h';

        if (typeof range !== 'string' || !['1h', '6h', '24h'].includes(range)) {
            return res.status(400).json({
                error: 'Invalid range. Use 1h, 6h, or 24h'
            });
        }

        const result = await getHostProcessSparklines(id, req.user.id, range);

        if (!result) {
            return res.status(404).json({ error: 'Host not found' });
        }

        return res.json(result);
    } catch (err) {
        console.error('Failed to fetch host process sparklines:', err);
        return res.status(500).json({
            error: 'Failed to fetch process sparklines'
        });
    }
});
router.get('/:id/processes/events', async (req, res) => {
    try {
        const id = Number(req.params.id);

        if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647) {
            return res.status(404).json({ error: 'Host not found' });
        }

        const range = req.query.range ?? '24h';
        if (!['1h', '6h', '24h', '7d'].includes(range)) {
            return res.status(400).json({ error: 'Invalid process event range' });
        }

        const rawLimit = req.query.limit ?? '100';
        if (!/^\d+$/.test(String(rawLimit))) {
            return res.status(400).json({ error: 'Invalid process event limit' });
        }

        const limit = Number(rawLimit);
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
            return res.status(400).json({
                error: 'Process event limit must be between 1 and 500'
            });
        }

        const result = await getHostProcessEvents(id, req.user.id, range, limit);

        if (!result) {
            return res.status(404).json({ error: 'Host not found' });
        }

        return res.json(result);
    } catch (err) {
        console.error('Failed to fetch host process events:', err);
        return res.status(500).json({ error: 'Failed to fetch process events' });
    }
});
router.get('/:id/processes/history', async (req, res) => {
    try {
        const id = Number(req.params.id);

        if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647) {
            return res.status(404).json({ error: 'Host not found' });
        }

        const range = req.query.range ?? '1h';
        const allowedRanges = ['1h', '6h', '24h', '7d'];

        if (typeof range !== 'string' || !allowedRanges.includes(range)) {
            return res.status(400).json({
                error: 'Invalid range. Use 1h, 6h, 24h, or 7d'
            });
        }

        let pid = null;

        if (req.query.pid !== undefined) {
            const rawPid = req.query.pid;

            if (
                typeof rawPid !== 'string' ||
                !/^\d+$/.test(rawPid) ||
                !Number.isSafeInteger(Number(rawPid))
            ) {
                return res.status(400).json({ error: 'Invalid process PID' });
            }

            pid = Number(rawPid);
        }

        let startedAt = null;

        if (req.query.started_at !== undefined) {
            const raw = req.query.started_at;
            const time = typeof raw === 'string' ? new Date(raw) : null;

            if (pid === null || !time || Number.isNaN(time.getTime())) {
                return res.status(400).json({
                    error: 'Invalid process start time (it also needs a PID)'
                });
            }

            startedAt = time.toISOString();
        }

        const history = await getHostProcessHistory(
            id,
            req.user.id,
            range,
            pid,
            startedAt
        );

        if (!history) {
            return res.status(404).json({ error: 'Host not found' });
        }

        return res.json(history);
    } catch (err) {
        console.error('Failed to fetch host process history:', err);
        return res.status(500).json({
            error: 'Failed to fetch process history'
        });
    }
});
router.get('/:id/processes', async (req, res) => {
    try {
        const id = Number(req.params.id);

        if (!Number.isInteger(id) || id <= 0 || id > 2147483647) {
            return res.status(404).json({ error: 'Host not found' });
        }

        const snapshot = await getHostProcesses(id, req.user.id);

        if (!snapshot) {
            return res.status(404).json({ error: 'Host not found' });
        }

        res.json(snapshot);
    } catch (err) {
        console.error('Failed to fetch host processes:', err);
        res.status(500).json({ error: 'Failed to fetch processes' });
    }
});

router.get('/:id', async (req, res) => {
    try {
        const id = Number(req.params.id);

        if (!Number.isInteger(id) || id <= 0 || id > 2147483647) {
            return res.status(404).json({ error: 'Host not found' });
        }

        const result = await pool.query(
            `SELECT
                h.id,
                h.name,
                h.tags,
                h.last_seen_at,
                h.created_at,
                ${statusSql('h', 3)} AS status,
                h.hostname,
                h.os,
                h.platform,
                h.arch,
                h.cpu_model,
                h.cpu_cores,
                h.total_memory_mb,
                h.ip_address,
                h.agent_version,
                h.boot_time,
                ${LATEST_METRIC_SELECT}
             FROM hosts h
             LEFT JOIN LATERAL (
                SELECT ${LATEST_METRIC_COLUMNS}
                FROM metrics
                WHERE host_id = h.id
                ORDER BY timestamp DESC
                LIMIT 1
             ) m ON true
             WHERE h.id = $1
               AND h.user_id = $2`,
            [id, req.user.id, OFFLINE_THRESHOLD_SECONDS]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Host not found' });
        }

        res.json(result.rows[0]);
    } catch (err) {
        console.error('Failed to fetch host:', err);
        res.status(500).json({ error: 'Failed to fetch host' });
    }
});

router.post('/register', async (req, res) => {

    try {

        
        const { name, tags } = req.body || {};

        const nameError = validateHostName(name);
        if (nameError) {
            return res.status(400).json({ error: nameError });
        }

        const trimmedName = name.trim();
        const tagResult = normalizeTags(tags);

        if (tagResult.error) {
            return res.status(400).json({ error: tagResult.error });
        }

        const normalizedTags = tagResult.tags;


        const existing = await pool.query(
            'SELECT id FROM hosts WHERE user_id = $1 AND name = $2',
            [req.user.id, trimmedName]
        );

        if (existing.rows.length > 0) {
            return res.status(409).json({
                error: 'A host with this name already exists'
            });
        }

        // The plaintext key is returned once and never stored: only its hash is.
        const apiKey = generateApiKey();

        const result = await pool.query(
            `INSERT INTO hosts (name, api_key_hash, user_id, tags)
             VALUES ($1, $2, $3, $4)
             RETURNING id, name, tags, created_at`,
            [trimmedName, hashApiKey(apiKey), req.user.id, normalizedTags]
        );

        res.status(201).json({
            ...result.rows[0],
            api_key: apiKey
        });

    } catch (err) {

        if (err.code === '23505') {
            return res.status(409).json({
                error: 'A host with this name already exists'
            });
        }

        console.error('Failed to register host:', err);

        res.status(500).json({
            error: 'Failed to register host'
        });

    }

});

// ---- ADDITION: edit host name / tags ----
router.patch('/:id', async (req, res) => {

    try {

        const hostId = Number(req.params.id);

        if (!Number.isInteger(hostId) || hostId <= 0 || hostId > 2147483647) {
            return res.status(404).json({ error: 'Host not found' });
        }

        const { name, tags } = req.body || {};

        if (name === undefined && tags === undefined) {
            return res.status(400).json({
                error: 'At least one of name or tags must be provided'
            });
        }

        let trimmedName = null;

        if (name !== undefined) {
            const nameError = validateHostName(name);

            if (nameError) {
                return res.status(400).json({ error: nameError });
            }

            trimmedName = name.trim();
        }

        let normalizedTags = null;

        if (tags !== undefined) {
            const tagResult = normalizeTags(tags);

            if (tagResult.error) {
                return res.status(400).json({ error: tagResult.error });
            }

            normalizedTags = tagResult.tags;
        }

        if (trimmedName !== null) {
            const duplicate = await pool.query(
                'SELECT id FROM hosts WHERE user_id = $1 AND name = $2 AND id <> $3',
                [req.user.id, trimmedName, hostId]
            );

            if (duplicate.rows.length > 0) {
                return res.status(409).json({
                    error: 'A host with this name already exists'
                });
            }
        }

        const result = await pool.query(
            `UPDATE hosts
 SET name = COALESCE($1, name),
     tags = COALESCE($2::text[], tags)
 WHERE id = $3
   AND user_id = $4
 RETURNING id, name, tags`,
            [trimmedName, normalizedTags, hostId, req.user.id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Host not found' });
        }

        res.json(result.rows[0]);

    } catch (err) {

        if (err.code === '23505') {
            return res.status(409).json({
                error: 'A host with this name already exists'
            });
        }

        console.error('Failed to update host:', err);

        res.status(500).json({ error: 'Failed to update host' });

    }

});

// ---- ADDITION: regenerate API key ----
router.post('/:id/regenerate-key', async (req, res) => {

    try {

        const hostId = Number(req.params.id);

        if (!Number.isInteger(hostId) || hostId <= 0 || hostId > 2147483647) {
            return res.status(404).json({ error: 'Host not found' });
        }

        const apiKey = generateApiKey();

        const result = await pool.query(
            `UPDATE hosts
             SET api_key_hash = $1
             WHERE id = $2
               AND user_id = $3
             RETURNING id, name`,
            [hashApiKey(apiKey), hostId, req.user.id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Host not found' });
        }

        await recordChange(req.user.id, 'Host API key regenerated', result.rows[0].name);

        // Shown once, never stored
        res.json({
            ...result.rows[0],
            api_key: apiKey
        });

    } catch (err) {

        console.error('Failed to regenerate API key:', err);

        res.status(500).json({ error: 'Failed to regenerate API key' });

    }

});

router.delete('/:id', async (req, res) => {
    try {
        const id = Number(req.params.id);

        if (!Number.isInteger(id) || id <= 0 || id > 2147483647) {
            return res.status(404).json({ error: 'Host not found' });
        }

        const result = await pool.query(
            `DELETE FROM hosts
             WHERE id = $1
               AND user_id = $2
             RETURNING id, name`,
            [id, req.user.id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: 'Host not found'
            });
        }

        await recordChange(req.user.id, 'Host deleted', result.rows[0].name);

        res.json({
            message: 'Host deleted successfully',
            host: result.rows[0]
        });
    } catch (err) {
        console.error('Failed to delete host:', err);

        res.status(500).json({
            error: 'Failed to delete host'
        });
    }
});

module.exports = router;