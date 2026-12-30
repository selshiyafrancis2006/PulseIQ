const {
    app,
    pool,
    resetDb,
    createUser,
    authHeader,
    request
} = require('./helpers');

beforeEach(async () => {
    await resetDb();
});

afterAll(async () => {
    await pool.end();
});

async function createHost(user, name) {
    const response = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name });

    expect(response.status).toBe(201);
    return response.body.id;
}

async function createMonitor(user, name) {
    const response = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({ name, url: 'https://example.com' });

    expect(response.status).toBe(201);
    return response.body.id;
}

function groups(user) {
    return request(app)
        .get('/api/service-health/groups')
        .set(authHeader(user.token));
}

function createGroup(user, body) {
    return request(app)
        .post('/api/service-health/groups')
        .set(authHeader(user.token))
        .send(body);
}

function getGroup(user, id) {
    return request(app)
        .get(`/api/service-health/groups/${id}`)
        .set(authHeader(user.token));
}

function updateGroup(user, id, body) {
    return request(app)
        .put(`/api/service-health/groups/${id}`)
        .set(authHeader(user.token))
        .send(body);
}

function deleteGroup(user, id) {
    return request(app)
        .delete(`/api/service-health/groups/${id}`)
        .set(authHeader(user.token));
}

test('creates a group containing monitor, host and APM members', async () => {
    const user = await createUser();
    const monitorId = await createMonitor(user, 'payments-monitor');
    const hostId = await createHost(user, 'payments-host');

    await pool.query(
        'UPDATE hosts SET last_seen_at = NOW() WHERE id = $1',
        [hostId]
    );

    await pool.query(
        `INSERT INTO traces
            (host_id, service_name, method, route, status_code, duration_ms)
         VALUES ($1, 'payments-api', 'GET', '/payments', 200, 100)`,
        [hostId]
    );

    const response = await createGroup(user, {
        name: 'Payment Platform',
        description: 'Payment infrastructure',
        members: [
            { type: 'monitor', monitor_id: monitorId },
            { type: 'host', host_id: hostId },
            { type: 'apm', host_id: hostId, service_name: 'payments-api' }
        ]
    });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
        name: 'Payment Platform',
        description: 'Payment infrastructure',
        status: expect.any(String)
    });
    expect(response.body.members).toHaveLength(3);
    expect(response.body.members.map(member => member.type).sort())
        .toEqual(['apm', 'host', 'monitor']);
    expect(response.body.members.every(member => member.service))
        .toBe(true);
});

test('lists groups with calculated status and member health', async () => {
    const user = await createUser();
    const hostId = await createHost(user, 'healthy-host');

    await pool.query(
        'UPDATE hosts SET last_seen_at = NOW() WHERE id = $1',
        [hostId]
    );

    const created = await createGroup(user, {
        name: 'Infrastructure',
        members: [{ type: 'host', host_id: hostId }]
    });

    const response = await groups(user);

    expect(response.status).toBe(200);
    expect(response.body.groups).toHaveLength(1);
    expect(response.body.groups[0].id).toBe(created.body.id);
    expect(response.body.groups[0].members[0].service.id)
        .toBe(`host:${hostId}`);
    expect(response.body.groups[0].status).toBe('Healthy');
});

test('updates group name, description and membership', async () => {
    const user = await createUser();
    const firstHost = await createHost(user, 'first-host');
    const secondHost = await createHost(user, 'second-host');

    const created = await createGroup(user, {
        name: 'Original group',
        members: [{ type: 'host', host_id: firstHost }]
    });

    const response = await updateGroup(user, created.body.id, {
        name: 'Updated group',
        description: 'Updated description',
        members: [{ type: 'host', host_id: secondHost }]
    });

    expect(response.status).toBe(200);
    expect(response.body.name).toBe('Updated group');
    expect(response.body.description).toBe('Updated description');
    expect(response.body.members).toHaveLength(1);
    expect(response.body.members[0].host_id).toBe(secondHost);
});

test('rejects members belonging to another user', async () => {
    const owner = await createUser();
    const otherUser = await createUser();
    const foreignHost = await createHost(owner, 'private-host');

    const response = await createGroup(otherUser, {
        name: 'Invalid group',
        members: [{ type: 'host', host_id: foreignHost }]
    });

    expect(response.status).toBe(400);
    expect(response.body.message).toMatch(/belong to your account/i);
});

test('rejects nonexistent APM services', async () => {
    const user = await createUser();
    const hostId = await createHost(user, 'apm-host');

    const response = await createGroup(user, {
        name: 'Invalid APM group',
        members: [{
            type: 'apm',
            host_id: hostId,
            service_name: 'missing-service'
        }]
    });

    expect(response.status).toBe(400);
    expect(response.body.message).toMatch(/APM service was not found/i);
});

test('rejects duplicate members and invalid member types', async () => {
    const user = await createUser();
    const hostId = await createHost(user, 'duplicate-host');

    const duplicate = await createGroup(user, {
        name: 'Duplicate group',
        members: [
            { type: 'host', host_id: hostId },
            { type: 'host', host_id: hostId }
        ]
    });

    const invalid = await createGroup(user, {
        name: 'Invalid group',
        members: [{ type: 'database', host_id: hostId }]
    });

    expect(duplicate.status).toBe(400);
    expect(duplicate.body.message).toMatch(/duplicate members/i);
    expect(invalid.status).toBe(400);
});

test('does not expose another user group', async () => {
    const owner = await createUser();
    const otherUser = await createUser();

    const created = await createGroup(owner, {
        name: 'Private group',
        members: []
    });

    const response = await getGroup(otherUser, created.body.id);

    expect(response.status).toBe(404);
});

test('rejects monitor, host and APM member IDs outside the PostgreSQL INTEGER range', async () => {
    const user = await createUser();

    const monitor = await createGroup(user, {
        name: 'Invalid monitor ID',
        members: [{ type: 'monitor', monitor_id: 2147483648 }]
    });

    const host = await createGroup(user, {
        name: 'Invalid host ID',
        members: [{ type: 'host', host_id: 2147483648 }]
    });

    const apm = await createGroup(user, {
        name: 'Invalid APM host ID',
        members: [{
            type: 'apm',
            host_id: 2147483648,
            service_name: 'api'
        }]
    });

    expect(monitor.status).toBe(400);
    expect(host.status).toBe(400);
    expect(apm.status).toBe(400);
});
test('rejects malformed group input and unauthenticated requests', async () => {
    const user = await createUser();

    const invalid = await createGroup(user, {
        name: '   ',
        members: []
    });

    const unauthenticated = await request(app)
        .get('/api/service-health/groups');

    expect(invalid.status).toBe(400);
    expect(unauthenticated.status).toBe(401);
});

test('deletes a group without deleting its underlying host', async () => {
    const user = await createUser();
    const hostId = await createHost(user, 'preserved-host');

    const created = await createGroup(user, {
        name: 'Temporary group',
        members: [{ type: 'host', host_id: hostId }]
    });

    const deleted = await deleteGroup(user, created.body.id);
    const missing = await getGroup(user, created.body.id);
    const host = await pool.query(
        'SELECT id FROM hosts WHERE id = $1 AND user_id = $2',
        [hostId, user.id]
    );

    expect(deleted.status).toBe(200);
    expect(missing.status).toBe(404);
    expect(host.rows).toHaveLength(1);
});

test('returns 404 when updating or deleting another user group', async () => {
    const owner = await createUser();
    const otherUser = await createUser();

    const created = await createGroup(owner, {
        name: 'Owned group',
        members: []
    });

    const updated = await updateGroup(otherUser, created.body.id, {
        name: 'Hijacked group'
    });

    const deleted = await deleteGroup(otherUser, created.body.id);

    expect(updated.status).toBe(404);
    expect(deleted.status).toBe(404);

    const stillOwned = await getGroup(owner, created.body.id);
    expect(stillOwned.status).toBe(200);
    expect(stillOwned.body.name).toBe('Owned group');
});
