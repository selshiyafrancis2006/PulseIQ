const {
    app,
    pool,
    request,
    resetDb,
    createUser,
    authHeader
} = require('./helpers');

let owner;
let other;
let ownedMonitor;
let otherMonitor;

beforeAll(async () => {
    await resetDb();
    owner = await createUser();
    other = await createUser();

    const createMonitor = async (token, name) => {
        const res = await request(app)
            .post('/api/monitors')
            .set(authHeader(token))
            .send({ name, url: 'https://example.com' });

        expect(res.status).toBe(201);
        return res.body.id;
    };

    ownedMonitor = await createMonitor(owner.token, 'public-page-monitor');
    otherMonitor = await createMonitor(other.token, 'private-owner-monitor');

    await pool.query(
        `INSERT INTO monitor_results
            (monitor_id, status, response_time_ms, status_code, checked_at)
         VALUES ($1, 'UP', 145, 200, NOW())`,
        [ownedMonitor]
    );
});

afterAll(async () => {
    await pool.end();
});

test('creates a private page and does not expose it publicly', async () => {
    const saved = await request(app)
        .put('/api/status-pages')
        .set(authHeader(owner.token))
        .send({
            title: 'Production Status',
            description: 'Production services',
            monitor_ids: [ownedMonitor]
        });

    expect(saved.status).toBe(200);
    expect(saved.body.page.is_public).toBe(false);
    expect(saved.body.page.slug).toBeTruthy();

    const publicPage = await request(app)
        .get(`/api/public/status/${saved.body.page.slug}`);

    expect(publicPage.status).toBe(404);
});

test('publishes a page containing only the selected owned monitors', async () => {
    const saved = await request(app)
        .put('/api/status-pages')
        .set(authHeader(owner.token))
        .send({
            title: 'Production Status',
            description: 'All production checks',
            is_public: true,
            monitor_ids: [ownedMonitor]
        });

    expect(saved.status).toBe(200);
    expect(saved.body.page.is_public).toBe(true);

    const publicPage = await request(app)
        .get(`/api/public/status/${saved.body.page.slug}`);

    expect(publicPage.status).toBe(200);
    expect(publicPage.body.title).toBe('Production Status');
    expect(publicPage.body.overall_status).toBe('OPERATIONAL');
    expect(publicPage.body.monitors).toHaveLength(1);
    expect(publicPage.body.monitors[0]).toMatchObject({
        id: ownedMonitor,
        name: 'public-page-monitor',
        status: 'UP',
        response_time_ms: 145
    });
    expect(publicPage.body.monitors.some(m => m.id === otherMonitor)).toBe(false);
});

test("rejects attempts to publish another user's monitor", async () => {
    const saved = await request(app)
        .put('/api/status-pages')
        .set(authHeader(owner.token))
        .send({
            title: 'Invalid selection',
            is_public: true,
            monitor_ids: [ownedMonitor, otherMonitor]
        });

    expect(saved.status).toBe(400);
});

test('rejects monitor IDs outside the PostgreSQL INTEGER range', async () => {
    const flatIds = await request(app)
        .put('/api/status-pages')
        .set(authHeader(owner.token))
        .send({
            title: 'Invalid integer ID',
            monitor_ids: [2147483648]
        });

    expect(flatIds.status).toBe(400);

    const detailedIds = await request(app)
        .put('/api/status-pages')
        .set(authHeader(owner.token))
        .send({
            title: 'Invalid nested integer ID',
            monitors: [{ id: 2147483648 }]
        });

    expect(detailedIds.status).toBe(400);
});

test('returns 404 for unknown public slugs', async () => {
    const res = await request(app)
        .get('/api/public/status/this-status-page-does-not-exist');

    expect(res.status).toBe(404);
});

test('returns the saved page configuration to its owner only', async () => {
    const saved = await request(app)
        .put('/api/status-pages')
        .set(authHeader(owner.token))
        .send({
            title: 'Configuration test',
            is_public: true,
            monitor_ids: [ownedMonitor]
        });

    expect(saved.status).toBe(200);

    const ownerConfig = await request(app)
        .get('/api/status-pages')
        .set(authHeader(owner.token));

    expect(ownerConfig.status).toBe(200);
    expect(ownerConfig.body.page.slug).toBe(saved.body.page.slug);
    expect(ownerConfig.body.monitor_ids).toContain(ownedMonitor);

    const otherConfig = await request(app)
        .get('/api/status-pages')
        .set(authHeader(other.token));

    expect(otherConfig.status).toBe(200);
    expect(otherConfig.body.page).toBeNull();
});

test('treats stale monitor results as UNKNOWN on public status pages', async () => {
    const saved = await request(app)
        .put('/api/status-pages')
        .set(authHeader(owner.token))
        .send({
            title: 'Stale result test',
            is_public: true,
            monitor_ids: [ownedMonitor]
        });

    expect(saved.status).toBe(200);

    const original = await pool.query(
        `SELECT checked_at FROM monitor_results
         WHERE monitor_id = $1 ORDER BY checked_at DESC LIMIT 1`,
        [ownedMonitor]
    );

    const originalCheckedAt = original.rows[0].checked_at;

    try {
        await pool.query(
            `UPDATE monitor_results
             SET checked_at = NOW() - INTERVAL '5 minutes'
             WHERE monitor_id = $1`,
            [ownedMonitor]
        );

        const publicPage = await request(app)
            .get(`/api/public/status/${saved.body.page.slug}`);

        expect(publicPage.status).toBe(200);
        expect(publicPage.body.overall_status).toBe('UNKNOWN');
        expect(publicPage.body.monitors).toHaveLength(1);
        expect(publicPage.body.monitors[0]).toMatchObject({
            id: ownedMonitor,
            status: 'UNKNOWN',
            response_time_ms: null
        });
        expect(publicPage.body.monitors[0].checked_at).not.toBeNull();
    } finally {
        await pool.query(
            `UPDATE monitor_results SET checked_at = $1
             WHERE monitor_id = $2`,
            [originalCheckedAt, ownedMonitor]
        );
    }
});

async function publishOwnerStatusPage(isPublic = true) {
    const saved = await request(app)
        .put('/api/status-pages')
        .set(authHeader(owner.token))
        .send({
            title: 'Incident Test Status',
            description: 'Incident integration tests',
            is_public: isPublic,
            monitor_ids: [ownedMonitor]
        });

    expect(saved.status).toBe(200);
    return saved.body.page;
}

test('creates incidents with initial history and exposes their lifecycle publicly', async () => {
    const page = await publishOwnerStatusPage(true);

    const created = await request(app)
        .post('/api/status-pages/incidents')
        .set(authHeader(owner.token))
        .send({
            title: 'Database connectivity issue',
            impact: 'major',
            message: 'We are investigating database connectivity.',
            monitor_ids: [ownedMonitor]
        });

    expect(created.status).toBe(201);
    expect(created.body.incident).toMatchObject({
        title: 'Database connectivity issue',
        impact: 'major',
        status: 'investigating'
    });

    const incidentId = created.body.incident.id;

    const identified = await request(app)
        .post(`/api/status-pages/incidents/${incidentId}/updates`)
        .set(authHeader(owner.token))
        .send({
            status: 'identified',
            message: 'The database connection pool is saturated.'
        });

    expect(identified.status).toBe(201);
    expect(identified.body.incident.status).toBe('identified');

    const resolved = await request(app)
        .post(`/api/status-pages/incidents/${incidentId}/updates`)
        .set(authHeader(owner.token))
        .send({
            status: 'resolved',
            message: 'Database connectivity has been restored.'
        });

    expect(resolved.status).toBe(201);
    expect(resolved.body.incident.status).toBe('resolved');
    expect(resolved.body.incident.resolved_at).not.toBeNull();

    const publicIncidents = await request(app)
        .get(`/api/public/status/${page.slug}/incidents`);

    expect(publicIncidents.status).toBe(200);
    expect(publicIncidents.headers['cache-control']).toBe('no-store');

    const incident = publicIncidents.body.incidents.find(
        item => item.id === incidentId
    );

    expect(incident).toBeDefined();
    expect(incident.status).toBe('resolved');
    expect(incident.affected_monitors).toEqual(
        expect.arrayContaining([
            expect.objectContaining({ id: ownedMonitor })
        ])
    );
    expect(incident.updates.map(update => update.status)).toEqual([
        'investigating',
        'identified',
        'resolved'
    ]);
});

test('only allows resolved incidents to reopen as investigating', async () => {
    await publishOwnerStatusPage(true);

    const created = await request(app)
        .post('/api/status-pages/incidents')
        .set(authHeader(owner.token))
        .send({
            title: 'Reopening lifecycle test',
            impact: 'minor',
            message: 'Investigating an initial issue.'
        });

    expect(created.status).toBe(201);
    const incidentId = created.body.incident.id;

    const resolved = await request(app)
        .post(`/api/status-pages/incidents/${incidentId}/updates`)
        .set(authHeader(owner.token))
        .send({
            status: 'resolved',
            message: 'The issue has been resolved.'
        });

    expect(resolved.status).toBe(201);
    expect(resolved.body.incident.resolved_at).not.toBeNull();

    const invalidReopen = await request(app)
        .post(`/api/status-pages/incidents/${incidentId}/updates`)
        .set(authHeader(owner.token))
        .send({
            status: 'identified',
            message: 'Attempting an invalid reopening.'
        });

    expect(invalidReopen.status).toBe(409);

    const reopened = await request(app)
        .post(`/api/status-pages/incidents/${incidentId}/updates`)
        .set(authHeader(owner.token))
        .send({
            status: 'investigating',
            message: 'The issue has returned and is being investigated.'
        });

    expect(reopened.status).toBe(201);
    expect(reopened.body.incident.status).toBe('investigating');
    expect(reopened.body.incident.resolved_at).toBeNull();
});
test('rejects foreign monitor links and prevents another user updating an incident', async () => {
    await publishOwnerStatusPage(true);

    const invalid = await request(app)
        .post('/api/status-pages/incidents')
        .set(authHeader(owner.token))
        .send({
            title: 'Invalid monitor incident',
            impact: 'minor',
            message: 'This must be rejected.',
            monitor_ids: [otherMonitor]
        });

    expect(invalid.status).toBe(400);

    const created = await request(app)
        .post('/api/status-pages/incidents')
        .set(authHeader(owner.token))
        .send({
            title: 'Owner-only incident',
            impact: 'minor',
            message: 'This incident belongs to the owner.'
        });

    expect(created.status).toBe(201);

    const incidentId = created.body.incident.id;

    const otherUpdate = await request(app)
        .post(`/api/status-pages/incidents/${incidentId}/updates`)
        .set(authHeader(other.token))
        .send({
            status: 'resolved',
            message: 'Unauthorized update attempt.'
        });

    expect(otherUpdate.status).toBe(404);

    const ownerIncidents = await request(app)
        .get('/api/status-pages/incidents')
        .set(authHeader(owner.token));

    expect(ownerIncidents.status).toBe(200);
    expect(ownerIncidents.body.incidents.some(
        incident => incident.id === incidentId
    )).toBe(true);

    const otherIncidents = await request(app)
        .get('/api/status-pages/incidents')
        .set(authHeader(other.token));

    expect(otherIncidents.status).toBe(200);
    expect(otherIncidents.body.incidents).toEqual([]);
});

test('does not expose incidents belonging to an unpublished status page', async () => {
    const page = await publishOwnerStatusPage(false);

    const created = await request(app)
        .post('/api/status-pages/incidents')
        .set(authHeader(owner.token))
        .send({
            title: 'Private incident',
            impact: 'minor',
            message: 'This announcement is private.'
        });

    expect(created.status).toBe(201);

    const publicIncidents = await request(app)
        .get(`/api/public/status/${page.slug}/incidents`);

    expect(publicIncidents.status).toBe(404);
});

async function createIncident(body) {
    return request(app)
        .post('/api/status-pages/incidents')
        .set(authHeader(owner.token))
        .send({ impact: 'minor', message: 'Looking into it.', ...body });
}

test('rejects incident creation with monitor IDs outside the PostgreSQL INTEGER range', async () => {
    await publishOwnerStatusPage(true);

    const response = await createIncident({
        title: 'Invalid monitor ID',
        monitor_ids: [2147483648]
    });

    expect(response.status).toBe(400);
});

test('rejects incident edits with monitor IDs outside the PostgreSQL INTEGER range', async () => {
    await publishOwnerStatusPage(true);

    const created = await createIncident({
        title: 'Incident edit validation',
        monitor_ids: [ownedMonitor]
    });

    expect(created.status).toBe(201);

    const response = await request(app)
        .patch(`/api/status-pages/incidents/${created.body.incident.id}`)
        .set(authHeader(owner.token))
        .send({ monitor_ids: [2147483648] });

    expect(response.status).toBe(400);
});
test("limits incidents to the page's own monitors, including existing ones", async () => {
    await pool.query('DELETE FROM status_page_incidents');
    const extra = await request(app)
        .post('/api/monitors')
        .set(authHeader(owner.token))
        .send({ name: 'not-on-page', url: 'https://example.com' });
    const page = await publishOwnerStatusPage(true);

    const rejected = await createIncident({ title: 'Off page', monitor_ids: [extra.body.id] });
    expect(rejected.status).toBe(400);

    const created = await createIncident({ title: 'On page', monitor_ids: [ownedMonitor] });
    expect(created.status).toBe(201);

    // Take the monitor off the page after the incident was announced.
    await request(app)
        .put('/api/status-pages')
        .set(authHeader(owner.token))
        .send({ title: 'Status', is_public: true, monitor_ids: [extra.body.id] });

    const publicList = await request(app).get(`/api/public/status/${page.slug}/incidents`);
    const ownerList = await request(app)
        .get('/api/status-pages/incidents')
        .set(authHeader(owner.token));

    expect(publicList.body.incidents[0].affected_monitors).toEqual([]);
    expect(ownerList.body.incidents[0].affected_monitors).toEqual([]);
});

test('counts open incidents in the headline and drops old history', async () => {
    await pool.query('DELETE FROM status_page_incidents');
    const page = await publishOwnerStatusPage(true);
    await pool.query(
        `INSERT INTO monitor_results (monitor_id, status, response_time_ms, checked_at)
         VALUES ($1, 'UP', 100, NOW())`,
        [ownedMonitor]
    );
    const overall = async () =>
        (await request(app).get(`/api/public/status/${page.slug}`)).body.overall_status;
    const resolve = (id) => request(app)
        .post(`/api/status-pages/incidents/${id}/updates`)
        .set(authHeader(owner.token))
        .send({ status: 'resolved', message: 'Fixed.' });

    expect(await overall()).toBe('OPERATIONAL');

    const old = await createIncident({ title: 'Old', impact: 'critical' });
    expect(await overall()).toBe('MAJOR_OUTAGE');
    await resolve(old.body.incident.id);
    expect(await overall()).toBe('OPERATIONAL');

    await pool.query(
        `UPDATE status_page_incidents SET resolved_at = NOW() - INTERVAL '15 days' WHERE id = $1`,
        [old.body.incident.id]
    );
    const recent = await createIncident({ title: 'Recent' });
    await resolve(recent.body.incident.id);
    await createIncident({ title: 'Open', impact: 'major' });

    const publicList = await request(app).get(`/api/public/status/${page.slug}/incidents`);
    expect(publicList.body.history_days).toBe(14);
    expect(publicList.body.incidents.map(item => item.title)).toEqual(['Open', 'Recent']);

    // The owner still sees everything, to be able to reopen it.
    const ownerList = await request(app)
        .get('/api/status-pages/incidents')
        .set(authHeader(owner.token));
    expect(ownerList.body.incidents.map(item => item.title)).toEqual(['Open', 'Recent', 'Old']);
});
