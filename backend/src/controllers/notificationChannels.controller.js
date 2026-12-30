const db = require('../config/db');
const { validatePublicHttpUrl } = require('../services/urlSecurity.service');
const { sendToChannel, isEmailConfigured } = require('../services/notification.service');
const { recordDelivery } = require('../services/channelDelivery.service');
const { sendCode, confirmCode } = require('../services/channelVerification.service');
const { encryptUrl, decryptUrl } = require('../services/notificationChannelCrypto.service');
const { recordChange } = require('../services/configHistory.service');
const { createSigningSecret } = require('../utils/webhookSignature');

const CHANNEL_TYPES = ['slack', 'webhook', 'email'];
const MAX_CHANNELS_PER_USER = 10;

function validateId(value) {
    return /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) &&
        Number(value) > 0 && Number(value) <= 2147483647;
}

function maskEmail(value) {
    if (typeof value !== 'string') return null;

    const [local, domain] = value.split('@');
    if (!local || !domain) return null;

    return `${local[0]}***@${domain}`;
}

// Webhook URLs and email recipients are sensitive.
// Never return their full values from the API.
function toPublic(row) {
    let url = '';

    if (row.type !== 'email' && row.url) {
        try {
            url = decryptUrl(row.url);
        } catch (error) {
            // A plain-text legacy URL or a key mismatch must not break the
            // whole list; the channel is shown without a URL hint.
            console.error(
                `Channel URL unreadable (channel_id: ${row.id}):`,
                error.message
            );
        }
    }

    let host = '';

    try {
        host = new URL(url).hostname;
    } catch {
        host = '';
    }

    return {
        id: row.id,
        type: row.type,
        name: row.name,
        is_active: row.is_active,
        created_at: row.created_at,
        url_hint: row.type !== 'email' && host
            ? `${host}/…${url.slice(-4)}`
            : null,
        email_hint: row.type === 'email' ? maskEmail(row.email) : null,
        verified: row.type !== 'email' || Boolean(row.email_verified_at),
        signed: Boolean(row.signing_secret),
        last_delivery_at: row.last_delivery_at ?? null,
        last_delivery_ok: row.last_delivery_ok ?? null,
        last_delivery_error: row.last_delivery_error ?? null
    };
}

async function validateChannelUrl(type, value) {
    if (typeof value !== 'string' || !value.trim() || value.length > 500) {
        return 'url must be a non-empty string of at most 500 characters';
    }

    let parsed;
    try {
        parsed = new URL(value.trim());
    } catch {
        return 'url must be a valid URL';
    }

    if (type === 'slack' &&
        (parsed.protocol !== 'https:' || parsed.hostname !== 'hooks.slack.com')) {
        return 'Slack URL must be an https://hooks.slack.com/... incoming webhook';
    }

    try {
        await validatePublicHttpUrl(parsed.href);
    } catch (error) {
        return error.message;
    }

    return null;
}

function validateEmail(value) {
    if (
        typeof value !== 'string' ||
        value.length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())
    ) {
        return 'email must be a valid email address of at most 254 characters';
    }

    return null;
}

const NOT_CONFIGURED = 'Email is not set up on this server';

const listChannels = async (req, res) => {
    try {
        const result = await db.query(
            `SELECT * FROM notification_channels
             WHERE user_id = $1 ORDER BY id`,
            [req.user.id]
        );
        res.json(result.rows.map(toPublic));
    } catch (error) {
        console.error('List channels failed:', error);
        res.status(500).json({ message: 'Failed to fetch channels' });
    }
};

const createChannel = async (req, res) => {
    try {
        const { type, name, url, email } = req.body || {};

        if (!CHANNEL_TYPES.includes(type)) {
            return res.status(400).json({
                message: `type must be one of: ${CHANNEL_TYPES.join(', ')}`
            });
        }

        if (typeof name !== 'string' || !name.trim() || name.trim().length > 100) {
            return res.status(400).json({
                message: 'name must be a non-empty string of at most 100 characters'
            });
        }

        let channelUrl = null;
        let channelEmail = null;

        if (type === 'email') {
            if (!isEmailConfigured()) {
                return res.status(400).json({ message: NOT_CONFIGURED });
            }
            const emailError = validateEmail(email);
            if (emailError) {
                return res.status(400).json({ message: emailError });
            }
            channelEmail = email.trim().toLowerCase();
        } else {
            const urlError = await validateChannelUrl(type, url);
            if (urlError) return res.status(400).json({ message: urlError });
            channelUrl = encryptUrl(url.trim());
        }

        const count = await db.query(
            'SELECT COUNT(*)::int AS n FROM notification_channels WHERE user_id = $1',
            [req.user.id]
        );
        if (count.rows[0].n >= MAX_CHANNELS_PER_USER) {
            return res.status(400).json({
                message: `You can have at most ${MAX_CHANNELS_PER_USER} channels`
            });
        }

        const secret = type === 'webhook' ? createSigningSecret() : null;

        const result = await db.query(
            `INSERT INTO notification_channels (user_id, type, name, url, email, signing_secret)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
            [req.user.id, type, name.trim(), channelUrl, channelEmail,
                secret && encryptUrl(secret)]
        );
        await recordChange(req.user.id, 'Channel added', `${name.trim()} (${type})`);

        const verificationError = type === 'email'
            ? await sendCode(result.rows[0], req.user.email)
            : null;

        res.status(201).json({
            ...toPublic(result.rows[0]),
            // Returned only here and when rotated.
            ...(secret && { signing_secret: secret }),
            ...(verificationError && { verification_error: verificationError })
        });
    } catch (error) {
        console.error('Create channel failed:', error);
        res.status(500).json({ message: 'Failed to create channel' });
    }
};

const updateChannel = async (req, res) => {
    const { id } = req.params;
    if (!validateId(id)) return res.status(400).json({ message: 'Invalid channel ID' });

    try {
        const body = req.body || {};
        const allowed = ['name', 'is_active', 'url', 'email'];
        const keys = Object.keys(body);

        if (!keys.length || keys.some((key) => !allowed.includes(key))) {
            return res.status(400).json({
                message: 'Provide supported fields: name, is_active, url, email'
            });
        }

        const current = await db.query(
            'SELECT * FROM notification_channels WHERE id = $1 AND user_id = $2',
            [Number(id), req.user.id]
        );
        if (!current.rows.length) {
            return res.status(404).json({ message: 'Channel not found' });
        }

        const channel = current.rows[0];
        const name = Object.hasOwn(body, 'name') ? body.name : channel.name;
        const isActive = Object.hasOwn(body, 'is_active')
            ? body.is_active : channel.is_active;

        if (typeof name !== 'string' || !name.trim() || name.trim().length > 100) {
            return res.status(400).json({
                message: 'name must be a non-empty string of at most 100 characters'
            });
        }
        if (typeof isActive !== 'boolean') {
            return res.status(400).json({ message: 'is_active must be a boolean' });
        }

        let url = channel.url;
        let email = channel.email;
        let destinationChanged = false;

        if (Object.hasOwn(body, 'url')) {
            if (channel.type === 'email') {
                return res.status(400).json({ message: 'An email channel has no url' });
            }
            const urlError = await validateChannelUrl(channel.type, body.url);
            if (urlError) return res.status(400).json({ message: urlError });
            url = encryptUrl(body.url.trim());
            destinationChanged = true;
        }

        if (Object.hasOwn(body, 'email')) {
            if (channel.type !== 'email') {
                return res.status(400).json({ message: 'This channel has no email address' });
            }
            const emailError = validateEmail(body.email);
            if (emailError) return res.status(400).json({ message: emailError });
            email = body.email.trim().toLowerCase();
            destinationChanged = email !== channel.email;
            if (destinationChanged && !isEmailConfigured()) {
                return res.status(400).json({ message: NOT_CONFIGURED });
            }
        }

        // A new destination starts with no delivery history, and a new address
        // must be verified again.
        const result = await db.query(
            `UPDATE notification_channels
             SET name = $1, is_active = $2, url = $5, email = $6,
                 email_verified_at = CASE WHEN $7 THEN NULL ELSE email_verified_at END,
                 last_delivery_at = CASE WHEN $7 THEN NULL ELSE last_delivery_at END,
                 last_delivery_ok = CASE WHEN $7 THEN NULL ELSE last_delivery_ok END,
                 last_delivery_error = CASE WHEN $7 THEN NULL ELSE last_delivery_error END
             WHERE id = $3 AND user_id = $4 RETURNING *`,
            [name.trim(), isActive, Number(id), req.user.id, url, email, destinationChanged]
        );

        const changes = [
            name.trim() !== channel.name && 'name',
            isActive !== channel.is_active && (isActive ? 'resumed' : 'paused'),
            destinationChanged && 'destination'
        ].filter(Boolean);

        if (changes.length) {
            await recordChange(
                req.user.id, 'Channel updated', `${name.trim()}: ${changes.join(', ')}`
            );
        }

        const verificationError = destinationChanged && channel.type === 'email'
            ? await sendCode(result.rows[0], req.user.email)
            : null;

        res.json({
            ...toPublic(result.rows[0]),
            ...(verificationError && { verification_error: verificationError })
        });
    } catch (error) {
        console.error('Update channel failed:', error);
        res.status(500).json({ message: 'Failed to update channel' });
    }
};

const verifyChannel = async (req, res) => {
    const { id } = req.params;
    const code = req.body?.code;
    if (!validateId(id)) return res.status(400).json({ message: 'Invalid channel ID' });

    try {
        const row = typeof code === 'string' && /^\d{6}$/.test(code.trim())
            ? await confirmCode(Number(id), req.user.id, code.trim())
            : null;

        if (!row) {
            return res.status(400).json({
                message: 'Wrong or expired code. After 5 attempts, resend a new one.'
            });
        }

        await recordChange(req.user.id, 'Email verified', row.name);
        res.json(toPublic(row));
    } catch (error) {
        console.error('Verify channel failed:', error);
        res.status(500).json({ message: 'Failed to verify channel' });
    }
};

const resendVerification = async (req, res) => {
    const { id } = req.params;
    if (!validateId(id)) return res.status(400).json({ message: 'Invalid channel ID' });

    try {
        const result = await db.query(
            `SELECT * FROM notification_channels
             WHERE id = $1 AND user_id = $2 AND type = 'email' AND email_verified_at IS NULL`,
            [Number(id), req.user.id]
        );
        if (!result.rows.length) {
            return res.status(404).json({ message: 'No unverified email channel found' });
        }

        const error = await sendCode(result.rows[0], req.user.email);
        if (error) return res.status(502).json({ message: error });

        res.json({ message: 'Verification code sent' });
    } catch (error) {
        console.error('Resend verification failed:', error);
        res.status(500).json({ message: 'Failed to send verification code' });
    }
};

const deleteChannel = async (req, res) => {
    const { id } = req.params;
    if (!validateId(id)) return res.status(400).json({ message: 'Invalid channel ID' });

    try {
        const result = await db.query(
            'DELETE FROM notification_channels WHERE id = $1 AND user_id = $2 RETURNING name',
            [Number(id), req.user.id]
        );
        if (!result.rows.length) {
            return res.status(404).json({ message: 'Channel not found' });
        }
        await recordChange(req.user.id, 'Channel deleted', result.rows[0].name);
        res.json({ message: 'Channel deleted' });
    } catch (error) {
        console.error('Delete channel failed:', error);
        res.status(500).json({ message: 'Failed to delete channel' });
    }
};

const testChannel = async (req, res) => {
    const { id } = req.params;
    if (!validateId(id)) return res.status(400).json({ message: 'Invalid channel ID' });

    try {
        const result = await db.query(
            `SELECT *, (SELECT timezone FROM users
                        WHERE users.id = notification_channels.user_id) AS time_zone
             FROM notification_channels WHERE id = $1 AND user_id = $2`,
            [Number(id), req.user.id]
        );
        if (!result.rows.length) {
            return res.status(404).json({ message: 'Channel not found' });
        }

        const channel = result.rows[0];

        if (channel.type === 'email' && !channel.email_verified_at) {
            return res.status(400).json({ ok: false, message: 'Verify this address first' });
        }

        try {
            const deliveryChannel = channel.type === 'email'
                ? channel
                : { ...channel, url: decryptUrl(channel.url) };

            await sendToChannel(deliveryChannel, {
                type: 'TEST',
                monitor: { id: 0, name: 'Test monitor', url: 'https://example.com' },
                message: 'This is a test notification from PulseIQ',
                occurredAt: new Date().toISOString()
            });
            await recordDelivery(channel.id, true);
            res.json({ ok: true });
        } catch (error) {
            await recordDelivery(channel.id, false, error.message);
            res.status(502).json({ ok: false, message: error.message });
        }
    } catch (error) {
        console.error('Test channel failed:', error);
        res.status(500).json({ message: 'Failed to test channel' });
    }
};

// Creates or replaces a webhook's secret. The old one stops working at once.
const rotateSigningSecret = async (req, res) => {
    const { id } = req.params;
    if (!validateId(id)) return res.status(400).json({ message: 'Invalid channel ID' });

    try {
        const secret = createSigningSecret();
        const result = await db.query(
            `UPDATE notification_channels SET signing_secret = $3
             WHERE id = $1 AND user_id = $2 AND type = 'webhook' RETURNING *`,
            [Number(id), req.user.id, encryptUrl(secret)]
        );
        if (!result.rows.length) {
            return res.status(404).json({ message: 'Webhook channel not found' });
        }

        await recordChange(req.user.id, 'Webhook secret generated', result.rows[0].name);
        res.json({ ...toPublic(result.rows[0]), signing_secret: secret });
    } catch (error) {
        console.error('Rotate signing secret failed:', error.message);
        res.status(500).json({ message: 'Failed to generate a signing secret' });
    }
};

module.exports = {
    rotateSigningSecret,
    listChannels,
    createChannel,
    updateChannel,
    deleteChannel,
    testChannel,
    verifyChannel,
    resendVerification
};

