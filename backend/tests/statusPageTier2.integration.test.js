const { app, pool, request, resetDb, createUser, authHeader } = require('./helpers');
const fs = require('fs');
const path = require('path');

let owner;
let other;
let api;
let web;

const asOwner = (req) => req.set(authHeader(owner.token));

const save = (body, user = owner) => request(app)
    .put('/api/status-pages')
    .set(authHeader(user.token))
    .send({ title: 'Status', is_public: true, ...body });

const createMonitor = async (name) => {
    const res = await asOwner(request(app).post('/api/monitors'))
        .send({ name, url: 'https://example.com' });
    expect(res.status).toBe(201);
    return res.body.id;
};

const createIncident = async (body = {}) => {
    const res = await asOwner(request(app).post('/api/status-pages/incidents'))
        .send({ title: 'Incident', impact: 'minor', message: 'Looking.', ...body });
    expect(res.status).toBe(201);
    return res.body.incident.id;
};

const addUpdate = (id, status) =>
    asOwner(request(app).post(`/api/status-pages/incidents/${id}/updates`))
        .send({ status, message: `now ${status}` });

const ownerIncidents = async () =>
    (await asOwner(request(app).get('/api/status-pages/incidents'))).body.incidents;

beforeAll(async () => {
    await resetDb();
    owner = await createUser();
    other = await createUser();
    api = await createMonitor('internal-api-01');
    web = await createMonitor('internal-web-01');
});

beforeEach(async () => {
    await pool.query('DELETE FROM status_page_incidents');
    await pool.query('DELETE FROM monitor_results');
    await pool.query('DELETE FROM monitor_rollups_1h');
});

afterAll(async () => {
    await pool.end();
});

test('shows public names, groups and order everywhere, never internal names', async () => {
    const saved = await save({
        monitors: [
            { id: web, display_name: 'Website', group_name: 'Front end' },
            { id: api, display_name: ' Public API ', group_name: '' }
        ]
    });
    expect(saved.status).toBe(200);
    const { slug } = saved.body.page;
    await createIncident({ monitor_ids: [api] });
    await pool.query(
        `INSERT INTO maintenance_windows (user_id, monitor_id, starts_at, ends_at)
         VALUES ($1, $2, NOW(), NOW() + INTERVAL '1 hour')`,
        [owner.id, web]
    );

    const page = await request(app).get(`/api/public/status/${slug}`);
    const incidents = await request(app).get(`/api/public/status/${slug}/incidents`);

    expect(page.body.monitors.map(m => [m.name, m.group])).toEqual([
        ['Website', 'Front end'],
        ['Public API', null]
    ]);
    expect(page.body.maintenance.active[0].monitors).toEqual(['Website']);
    expect(incidents.body.incidents[0].affected_monitors[0].name).toBe('Public API');
    expect(JSON.stringify([page.body, incidents.body])).not.toContain('internal-');

    // Saving only the IDs keeps the names.
    const again = await save({ monitor_ids: [api, web] });
    expect(again.body.monitors.map(m => m.display_name)).toEqual(['Public API', 'Website']);
    await pool.query('DELETE FROM maintenance_windows');
});

test('rejects invalid public names', async () => {
    for (const monitors of [
        [{ id: api, display_name: 'x'.repeat(81) }],
        [{ id: api, group_name: 5 }],
        [{ id: api }, { id: api }],
        [null]
    ]) {
        expect((await save({ monitors })).status).toBe(400);
    }
});

test('validates custom addresses and blocks reserved and duplicate ones', async () => {
    const saved = await save({ slug: 'Acme-Co' });
    expect(saved.status).toBe(200);
    expect(saved.body.page.slug).toBe('acme-co');
    expect((await request(app).get('/api/public/status/acme-co')).status).toBe(200);

    // Leaving it empty keeps the current address.
    expect((await save({ slug: '' })).body.page.slug).toBe('acme-co');

    for (const slug of ['admin', 'preview', 'ab', '-acme', 'acme!', 'a b c']) {
        expect((await save({ slug })).status).toBe(400);
    }
    const duplicate = await save({ slug: 'acme-co' }, other);
    expect(duplicate.status).toBe(409);
});

test('previews an unpublished page for its owner only', async () => {
    const saved = await save({ is_public: false, monitor_ids: [api] });
    await createIncident({ title: 'Draft incident' });

    const preview = await asOwner(request(app).get('/api/status-pages/preview'));
    expect(preview.status).toBe(200);
    expect(preview.body.is_public).toBe(false);
    expect(preview.body.monitors).toHaveLength(1);
    expect(preview.body.incidents[0].title).toBe('Draft incident');

    expect((await request(app).get(`/api/public/status/${saved.body.page.slug}`)).status).toBe(404);
    expect((await request(app).get('/api/status-pages/preview')).status).toBe(401);
});

test('computes 90 days of uptime from rollups plus the latest raw checks', async () => {
    const saved = await save({ monitor_ids: [api] });
    await pool.query(
        `INSERT INTO monitor_rollups_1h (monitor_id, bucket_start, total_checks, up_checks)
         VALUES ($1, date_trunc('hour', NOW() - INTERVAL '10 days', 'UTC'), 100, 99),
                ($1, date_trunc('hour', NOW() - INTERVAL '100 days', 'UTC'), 100, 0),
                ($1, date_trunc('hour', NOW(), 'UTC'), 500, 0)`,
        [api]
    );
    await pool.query(
        `INSERT INTO monitor_results (monitor_id, status, in_maintenance, checked_at)
         VALUES ($1, 'UP', false, NOW()), ($1, 'DOWN', true, NOW())`,
        [api]
    );

    const res = await request(app).get(`/api/public/status/${saved.body.page.slug}`);
    const { uptime } = res.body.monitors[0];

    expect(uptime.days).toHaveLength(90);
    expect(uptime.days[89]).toBe(100);
    expect(uptime.days[79]).toBe(99);
    expect(uptime.days[0]).toBeNull();
    // 100 of 101 checks, rounded down. The old and not-yet-final buckets are ignored.
    expect(uptime.percent).toBe(99);
});

test('the migration can run again and backfills missing hours', async () => {
    await pool.query(
        `INSERT INTO monitor_results (monitor_id, status, checked_at)
         VALUES ($1, 'UP', NOW() - INTERVAL '5 days')`,
        [api]
    );
    const sql = fs.readFileSync(
        path.join(__dirname, '../migrations/20261230_status_page_tier2.sql'), 'utf8'
    );
    await pool.query(sql);
    await pool.query(sql);

    const rollups = await pool.query('SELECT total_checks, up_checks FROM monitor_rollups_1h');
    expect(rollups.rows).toEqual([{ total_checks: 1, up_checks: 1 }]);
});

test('edits incidents and updates', async () => {
    await save({ monitor_ids: [api, web] });
    const id = await createIncident({ monitor_ids: [api] });
    const [{ updates }] = await ownerIncidents();

    const edited = await asOwner(request(app).patch(`/api/status-pages/incidents/${id}`))
        .send({ title: ' Renamed ', impact: 'critical', monitor_ids: [web] });
    expect(edited.status).toBe(200);

    const message = await asOwner(request(app)
        .patch(`/api/status-pages/incidents/${id}/updates/${updates[0].id}`))
        .send({ message: 'Corrected.' });
    expect(message.status).toBe(200);

    const [incident] = await ownerIncidents();
    expect(incident).toMatchObject({ title: 'Renamed', impact: 'critical' });
    expect(incident.affected_monitors.map(m => m.id)).toEqual([web]);
    expect(incident.updates[0].message).toBe('Corrected.');

    const bad = await asOwner(request(app).patch(`/api/status-pages/incidents/${id}`))
        .send({ title: 'x', impact: 'minor', monitor_ids: [999999] });
    expect(bad.status).toBe(400);
    expect((await ownerIncidents())[0].title).toBe('Renamed');
});

test('deleting an update restores the earlier status; the last one stays', async () => {
    await save({ monitor_ids: [api] });
    const id = await createIncident();
    const resolved = (await addUpdate(id, 'resolved')).body.update.id;

    const removed = await asOwner(request(app)
        .delete(`/api/status-pages/incidents/${id}/updates/${resolved}`));
    expect(removed.status).toBe(200);
    expect(removed.body.incident).toMatchObject({ status: 'investigating', resolved_at: null });

    const [{ updates }] = await ownerIncidents();
    const last = await asOwner(request(app)
        .delete(`/api/status-pages/incidents/${id}/updates/${updates[0].id}`));
    expect(last.status).toBe(409);

    expect((await asOwner(request(app).delete(`/api/status-pages/incidents/${id}`))).status).toBe(200);
    expect(await ownerIncidents()).toEqual([]);
});

test("another user cannot change or delete the owner's incidents", async () => {
    await save({ monitor_ids: [api] });
    const id = await createIncident();
    const [{ updates }] = await ownerIncidents();
    const base = `/api/status-pages/incidents/${id}`;

    const attempts = [
        request(app).patch(base).send({ title: 'x', impact: 'minor' }),
        request(app).delete(base),
        request(app).patch(`${base}/updates/${updates[0].id}`).send({ message: 'x' }),
        request(app).delete(`${base}/updates/${updates[0].id}`)
    ];
    for (const attempt of attempts) {
        expect((await attempt.set(authHeader(other.token))).status).toBe(404);
    }
    expect((await ownerIncidents())[0].title).toBe('Incident');
});

test('paginates resolved incidents, including old ones', async () => {
    const { slug } = (await save({ monitor_ids: [api] })).body.page;
    for (let index = 0; index < 12; index += 1) {
        const id = await createIncident({ title: `Past ${index}` });
        await addUpdate(id, 'resolved');
        await pool.query(
            `UPDATE status_page_incidents
             SET resolved_at = NOW() - ($2::int * INTERVAL '10 days') WHERE id = $1`,
            [id, index]
        );
    }
    await createIncident({ title: 'Still open' });

    const history = (page) => request(app).get(`/api/public/status/${slug}/history${page}`);
    const first = await history('');
    const second = await history('?page=2');

    expect(first.body).toMatchObject({ page: 1, total_pages: 2 });
    expect(first.body.incidents).toHaveLength(10);
    expect(first.body.incidents[0].title).toBe('Past 0');
    expect(second.body.incidents.map(i => i.title)).toEqual(['Past 10', 'Past 11']);
    expect((await history('?page=0')).status).toBe(400);

    await save({ is_public: false, monitor_ids: [api] });
    expect((await history('')).status).toBe(404);
});
