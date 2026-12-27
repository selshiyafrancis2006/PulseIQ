const crypto = require('crypto');
const db = require('../config/db');
const JWT_SECRET = require('../config/jwt');
const { isEmailConfigured, createSmtpTransporter } = require('./notification.service');
const { publicAppUrl } = require('../utils/publicAppUrl');

const MAX_SUBSCRIBERS = 500;
const MAX_PENDING_SUBSCRIBERS = 50;
const MAX_ATTEMPTS = 5;
const BATCH = 50;
const CONFIRM_HOURS = 48;
const RESEND_MINUTES = 10;

const subscriptionsAvailable = () => Boolean(publicAppUrl()) && isEmailConfigured();

// Links are signed rather than stored: "<subscriber id>.<signature>".
const sign = (purpose, id) => crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`status-page:${purpose}:${id}`)
    .digest('base64url');

const makeToken = (purpose, id) => `${id}.${sign(purpose, id)}`;

function readToken(purpose, token) {
    const match = /^([1-9]\d{0,17})\.([A-Za-z0-9_-]{43})$/.exec(String(token || ''));
    if (!match) return null;
    const expected = Buffer.from(sign(purpose, match[1]));
    return crypto.timingSafeEqual(expected, Buffer.from(match[2])) ? match[1] : null;
}

const link = (action, id) =>
    `${publicAppUrl()}/status-email/${action}?token=${makeToken(action, id)}`;

const oneLine = value => String(value).replace(/[\r\n]+/g, ' ');

const enqueue = (client, subscriberId, subject, body) => client.query(
    `INSERT INTO status_page_email_outbox (subscriber_id, subject, body)
     VALUES ($1, $2, $3)`,
    [subscriberId, oneLine(subject).slice(0, 300), body]
);

// Adds an unconfirmed subscriber and queues the confirmation email. The caller
// gives the same reply whatever happens here, so nobody can use the form to
// find out who subscribes.
async function subscribe(page, email) {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        // Locks the page so the subscriber limit holds under parallel requests.
        await client.query('SELECT id FROM status_pages WHERE id = $1 FOR UPDATE', [page.id]);

        // Addresses that never confirmed are not kept.
        await client.query(
            `DELETE FROM status_page_subscribers
             WHERE status_page_id = $1 AND confirmed_at IS NULL
               AND confirmation_sent_at < NOW() - ($2::int * INTERVAL '1 hour')`,
            [page.id, CONFIRM_HOURS]
        );

        const existing = await client.query(
            `SELECT id, confirmed_at,
                    confirmation_sent_at < NOW() - ($3::int * INTERVAL '1 minute') AS can_resend
             FROM status_page_subscribers WHERE status_page_id = $1 AND email = $2`,
            [page.id, email, RESEND_MINUTES]
        );

        let id = null;
        const current = existing.rows[0];
        if (!current) {
            const added = await client.query(
                `INSERT INTO status_page_subscribers (status_page_id, email)
                 SELECT $1, $2
                 WHERE (
                     SELECT COUNT(*) FROM status_page_subscribers
                     WHERE status_page_id = $1 AND confirmed_at IS NULL
                 ) < $3
                 RETURNING id`,
                [page.id, email, MAX_PENDING_SUBSCRIBERS]
            );
            id = added.rows[0]?.id || null;
        } else if (!current.confirmed_at && current.can_resend) {
            id = current.id;
            await client.query(
                'UPDATE status_page_subscribers SET confirmation_sent_at = NOW() WHERE id = $1',
                [id]
            );
        }

        if (id) {
            await enqueue(client, id, `Confirm your subscription to ${page.title}`,
                `Confirm that you want email updates from the status page "${page.title}":\n\n` +
                `${link('confirm', id)}\n\n` +
                `The link works for ${CONFIRM_HOURS} hours. If you did not ask for this, ignore this email.`);
        }
        await client.query('COMMIT');
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        throw err;
    } finally {
        client.release();
    }
}

async function confirm(token) {
    const id = readToken('confirm', token);
    if (!id) return false;

    const client = await db.connect();

    try {
        await client.query('BEGIN');

        const subscriber = await client.query(
            'SELECT status_page_id FROM status_page_subscribers WHERE id = $1',
            [id]
        );

        if (!subscriber.rows.length) {
            await client.query('COMMIT');
            return false;
        }

        const pageId = subscriber.rows[0].status_page_id;

        await client.query(
            'SELECT id FROM status_pages WHERE id = $1 FOR UPDATE',
            [pageId]
        );

        const result = await client.query(
            `UPDATE status_page_subscribers
             SET confirmed_at = COALESCE(confirmed_at, NOW())
             WHERE id = $1 AND (
                 confirmed_at IS NOT NULL
                 OR (
                     confirmation_sent_at >= NOW() - ($2::int * INTERVAL '1 hour')
                     AND (
                         SELECT COUNT(*)
                         FROM status_page_subscribers
                         WHERE status_page_id = $3
                           AND confirmed_at IS NOT NULL
                     ) < $4
                 )
             )
             RETURNING id`,
            [id, CONFIRM_HOURS, pageId, MAX_SUBSCRIBERS]
        );

        await client.query('COMMIT');
        return result.rows.length > 0;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}
async function unsubscribe(token) {
    const id = readToken('unsubscribe', token);
    if (!id) return false;
    await db.query('DELETE FROM status_page_subscribers WHERE id = $1', [id]);
    return true;
}

// Queues one email per confirmed subscriber, inside the incident's own
// transaction: a saved update is never left without its emails.
async function queueIncidentEmails(client, pageId, incidentId, update) {
    const found = await client.query(
        `SELECT sp.title AS page_title, sp.slug, i.title
         FROM status_pages sp
         JOIN status_page_incidents i ON i.status_page_id = sp.id
         WHERE sp.id = $1 AND i.id = $2 AND sp.is_public AND sp.allow_subscribers`,
        [pageId, incidentId]
    );
    if (!found.rows.length || !subscriptionsAvailable()) return;

    const { page_title: pageTitle, slug, title } = found.rows[0];
    const subscribers = await client.query(
        `SELECT id FROM status_page_subscribers
         WHERE status_page_id = $1 AND confirmed_at IS NOT NULL`,
        [pageId]
    );

    for (const { id } of subscribers.rows) {
        await enqueue(client, id, `[${pageTitle}] ${title} (${update.status})`,
            `${title}\nStatus: ${update.status}\n\n${update.message}\n\n` +
            `Current status: ${publicAppUrl()}/status/${slug}\n\n` +
            `Unsubscribe: ${link('unsubscribe', id)}`);
    }
}

// Sends due emails. Claiming moves next_attempt_at forward first, so two
// processes never send the same row and a crash only delays it.
async function sendDueEmails() {
    if (!subscriptionsAvailable()) return 0;

    const due = await db.query(
        `UPDATE status_page_email_outbox o
         SET attempts = o.attempts + 1,
             next_attempt_at = NOW() + (o.attempts + 1) * INTERVAL '5 minutes'
         FROM status_page_subscribers s
         WHERE s.id = o.subscriber_id AND o.id IN (
            SELECT id FROM status_page_email_outbox
            WHERE next_attempt_at <= NOW()
            ORDER BY id LIMIT $1
            FOR UPDATE SKIP LOCKED)
         RETURNING o.id, o.subject, o.body, o.attempts, o.subscriber_id, s.email`,
        [BATCH]
    );
    if (!due.rows.length) return 0;

    const transporter = createSmtpTransporter();
    let sent = 0;
    try {
        for (const row of due.rows.sort((a, b) => Number(a.id) - Number(b.id))) {
            let done = false;
            try {
                await transporter.sendMail({
                    from: process.env.SMTP_FROM,
                    to: row.email,
                    subject: row.subject,
                    text: row.body,
                    headers: {
                        'List-Unsubscribe': `<${link('unsubscribe', row.subscriber_id)}>`
                    }
                });
                sent += 1;
                done = true;
            } catch (err) {
                console.error(`Status page email ${row.id} failed:`, err.message);
                done = row.attempts >= MAX_ATTEMPTS;
            }
            if (done) {
                await db.query('DELETE FROM status_page_email_outbox WHERE id = $1', [row.id]);
            }
        }
    } finally {
        transporter.close();
    }
    return sent;
}

module.exports = {
    subscriptionsAvailable, subscribe, confirm, unsubscribe,
    queueIncidentEmails, sendDueEmails, makeToken, MAX_SUBSCRIBERS, MAX_PENDING_SUBSCRIBERS
};
