process.env.STATUS_SUBSCRIBES_PER_MINUTE = '100';

const mockSendMail = jest.fn().mockResolvedValue({});
jest.mock('nodemailer', () => ({
    createTransport: () => ({ sendMail: mockSendMail, close: () => {} })
}));

const { app, pool, request, resetDb, createUser, authHeader } = require('./helpers');
const { sendDueEmails, makeToken, subscribe: subscribeSubscriber, confirm } = require('../src/services/statusPageSubscribers');
const { clearStatusPageCache } = require('../src/services/statusPageCache');

let owner;
let api;
let slug;

const asOwner = (req) => req.set(authHeader(owner.token));
const save = (body = {}) => asOwner(request(app).put('/api/status-pages')).send({
    title: 'Acme <Status>', is_public: true, slug: 'tier3', monitor_ids: [api], ...body
});
const publicGet = (path = '') => request(app).get(`/api/public/status/${slug}${path}`);
const subscribe = (email) => request(app)
    .post(`/api/public/status/${slug}/subscribers`).send({ email });
const createIncident = () => asOwner(request(app).post('/api/status-pages/incidents'))
    .send({ title: 'Down & out', impact: 'major', message: 'Looking <now>.' });
const tokenIn = (text, action) =>
    new RegExp(`/status-email/${action}\\?token=(\\S+)`).exec(text)[1];
const use = (action, token) => request(app)
    .post(`/api/public/status/subscriptions/${action}`).send({ token });

beforeAll(async () => {
    Object.assign(process.env, {
        SMTP_HOST: 'smtp.test', SMTP_FROM: 'status@acme.test', APP_URL: 'https://app.acme.test'
    });
    await resetDb();
    owner = await createUser();
    api = (await asOwner(request(app).post('/api/monitors'))
        .send({ name: 'api', url: 'https://example.com' })).body.id;
});

beforeEach(async () => {
    mockSendMail.mockClear();
    delete process.env.STATUS_PAGE_CACHE_SECONDS;
    clearStatusPageCache();
    await pool.query('DELETE FROM status_page_subscribers');
    await pool.query('DELETE FROM status_page_incidents');
    await pool.query('DELETE FROM monitor_rollups_1h');
    slug = (await save({
        allow_subscribers: true, show_response_times: false,
        logo_url: null, accent_color: null, support_url: null
    })).body.page.slug;
});

afterAll(async () => {
    await pool.end();
});

test('validates branding and keeps options that are left out', async () => {
    for (const bad of [
        { logo_url: 'http://x.test/a.png' }, { logo_url: 'javascript:alert(1)' },
        { support_url: 'javascript:alert(1)' }, { accent_color: 'red' },
        { show_response_times: 'yes' }
    ]) {
        expect((await save(bad)).status).toBe(400);
    }
    await save({ accent_color: '#112233', support_url: 'mailto:help@acme.test' });
    await save();
    expect((await publicGet()).body).toMatchObject({
        accent_color: '#112233', support_url: 'mailto:help@acme.test', subscriptions_enabled: true
    });
});

test('response times appear only when the page turns them on', async () => {
    await pool.query(
        `INSERT INTO monitor_rollups_1h (monitor_id, bucket_start, total_checks, up_checks, avg_response_ms)
         VALUES ($1, date_trunc('hour', NOW() - INTERVAL '2 hours'), 10, 10, 120.4),
                ($1, date_trunc('hour', NOW() - INTERVAL '9 days'), 10, 10, 999)`,
        [api]
    );
    expect((await publicGet()).body.monitors[0].response_times).toBeUndefined();

    await save({ show_response_times: true });
    const series = (await publicGet()).body.monitors[0].response_times;
    expect(series.map(([, ms]) => ms)).toEqual([120]);
});

test('subscribes with confirmation, emails updates and unsubscribes', async () => {
    expect((await subscribe('not-an-email')).status).toBe(400);
    expect((await subscribe('A@Acme.test')).status).toBe(202);
    // A repeat gives the same answer and sends nothing more.
    expect((await subscribe('a@acme.test')).status).toBe(202);

    expect(await sendDueEmails()).toBe(1);
    const confirmation = mockSendMail.mock.calls[0][0];
    expect(confirmation.to).toBe('a@acme.test');

    // Unconfirmed addresses get no incident emails.
    await createIncident();
    expect(await sendDueEmails()).toBe(0);

    const token = tokenIn(confirmation.text, 'confirm');
    expect((await use('unsubscribe', token)).status).toBe(400);
    expect((await use('confirm', `${token.slice(0, -2)}xx`)).status).toBe(400);
    expect((await use('confirm', token)).status).toBe(200);

    mockSendMail.mockClear();
    await createIncident();
    expect(await sendDueEmails()).toBe(1);
    const update = mockSendMail.mock.calls[0][0];
    expect(update.text).toContain('Looking <now>.');
    expect(update.headers['List-Unsubscribe']).toContain('/status-email/unsubscribe');

    expect((await use('unsubscribe', tokenIn(update.text, 'unsubscribe'))).status).toBe(200);
    const left = await pool.query('SELECT 1 FROM status_page_subscribers');
    expect(left.rows).toHaveLength(0);
});

test('expired confirmations are refused and failed sends are retried', async () => {
    await subscribe('b@acme.test');
    const { rows } = await pool.query('SELECT id FROM status_page_subscribers');

    mockSendMail.mockRejectedValueOnce(new Error('smtp down'));
    expect(await sendDueEmails()).toBe(0);
    await pool.query('UPDATE status_page_email_outbox SET next_attempt_at = NOW()');
    expect(await sendDueEmails()).toBe(1);

    await pool.query(
        `UPDATE status_page_subscribers SET confirmation_sent_at = NOW() - INTERVAL '3 days'`
    );
    expect((await use('confirm', makeToken('confirm', rows[0].id))).status).toBe(400);
});


test('confirmed and pending subscriber limits are independent', async () => {
    const pageResult = await pool.query(
        'SELECT id, title FROM status_pages WHERE slug = $1',
        [slug]
    );
    const page = pageResult.rows[0];
    expect(page).toBeTruthy();

    await pool.query(
        `INSERT INTO status_page_subscribers (status_page_id, email, confirmed_at)
         SELECT $1, 'confirmed-' || n || '@acme.test', NOW()
         FROM generate_series(1, 500) AS series(n)`,
        [page.id]
    );

    for (let i = 1; i <= 50; i++) {
        await subscribeSubscriber(page, `pending-${i}@acme.test`);
    }

    let counts = await pool.query(
        `SELECT
             COUNT(*) FILTER (WHERE confirmed_at IS NOT NULL)::int AS confirmed,
             COUNT(*) FILTER (WHERE confirmed_at IS NULL)::int AS pending
         FROM status_page_subscribers
         WHERE status_page_id = $1`,
        [page.id]
    );

    expect(counts.rows[0]).toEqual({ confirmed: 500, pending: 50 });

    await subscribeSubscriber(page, 'pending-51@acme.test');

    counts = await pool.query(
        `SELECT COUNT(*)::int AS pending
         FROM status_page_subscribers
         WHERE status_page_id = $1 AND confirmed_at IS NULL`,
        [page.id]
    );
    expect(counts.rows[0].pending).toBe(50);

    const pending = await pool.query(
        `SELECT id FROM status_page_subscribers
         WHERE status_page_id = $1 AND confirmed_at IS NULL
         ORDER BY id LIMIT 1`,
        [page.id]
    );

    expect(await confirm(makeToken('confirm', pending.rows[0].id))).toBe(false);
});
test('subscriptions can be turned off', async () => {
    await save({ allow_subscribers: false });
    expect((await subscribe('c@acme.test')).status).toBe(404);
    expect((await publicGet()).body.subscriptions_enabled).toBe(false);
});

test('serves an escaped RSS feed for published pages only', async () => {
    await createIncident();
    const feed = await publicGet('/feed.xml');
    expect(feed.status).toBe(200);
    expect(feed.headers['content-type']).toContain('application/rss+xml');
    expect(feed.text).toContain('<title>Acme &lt;Status&gt;</title>');
    expect(feed.text).toContain('Down &amp; out (investigating)');
    expect(feed.text).toContain('Looking &lt;now&gt;.');

    await save({ is_public: false });
    expect((await publicGet('/feed.xml')).status).toBe(404);
});

test('caches public views and clears them when the owner changes something', async () => {
    process.env.STATUS_PAGE_CACHE_SECONDS = '60';
    expect((await publicGet()).body.title).toBe('Acme <Status>');

    await pool.query(`UPDATE status_pages SET title = 'Changed in the database'`);
    expect((await publicGet()).body.title).toBe('Acme <Status>');

    await save({ title: 'Saved by owner' });
    expect((await publicGet()).body.title).toBe('Saved by owner');

    expect((await publicGet('/incidents')).body.incidents).toHaveLength(0);
    await createIncident();
    expect((await publicGet('/incidents')).body.incidents).toHaveLength(1);

    await save({ is_public: false });
    expect((await publicGet()).status).toBe(404);
});
