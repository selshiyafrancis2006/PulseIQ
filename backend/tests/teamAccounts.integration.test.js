const { app, pool, request, resetDb, createUser, authHeader } = require('./helpers');

let owner;
let ownerAuth;
let hostId;
const originalDemoViewerEmail = process.env.DEMO_VIEWER_EMAIL;

const addMember = (email, role, auth = ownerAuth) =>
    request(app).post('/api/account/team').set(auth)
        .send({ email, role, password: 'member-pass-1', current_password: 'password123' });

const signIn = async (email, password = 'member-pass-1') => {
    const response = await request(app).post('/api/auth/login').send({ email, password });
    return authHeader(response.body.token);
};

beforeAll(async () => {
    await resetDb();
    owner = await createUser();
    ownerAuth = authHeader(owner.token);
    hostId = (await request(app).post('/api/hosts/register').set(ownerAuth).send({ name: 'shared' })).body.id;
    await addMember('viewer@test.dev', 'viewer');
    await addMember('editor@test.dev', 'editor');
});

afterAll(async () => {
    if (originalDemoViewerEmail === undefined) {
        delete process.env.DEMO_VIEWER_EMAIL;
    } else {
        process.env.DEMO_VIEWER_EMAIL = originalDemoViewerEmail;
    }
    await pool.end();
});

test('a viewer reads the owner\'s data and cannot change it', async () => {
    const viewer = await signIn('viewer@test.dev');

    expect((await request(app).get(`/api/hosts/${hostId}`).set(viewer)).status).toBe(200);
    expect((await request(app).delete(`/api/hosts/${hostId}`).set(viewer)).status).toBe(403);
    expect((await request(app).post('/API/Dashboards/').set(viewer).send({ name: 'x' })).status).toBe(403);
    expect((await request(app).put('/api/account/preferences').set(viewer).send({ timezone: 'UTC' })).status).toBe(403);
});

test('an editor changes monitoring but not the team', async () => {
    const editor = await signIn('editor@test.dev');
    const created = await request(app).post('/api/dashboards').set(editor).send({ name: 'ops' });

    expect(created.status).toBe(201);
    expect((await request(app).get('/api/dashboards').set(ownerAuth)).body).toHaveLength(1);
    expect((await request(app).get('/api/account/team').set(editor)).status).toBe(403);
    expect((await addMember('more@test.dev', 'viewer', editor)).status).toBe(403);
});

test('adding a member needs the owner password and a new email', async () => {
    const wrong = await request(app).post('/api/account/team').set(ownerAuth)
        .send({ email: 'x@test.dev', role: 'viewer', password: 'member-pass-1', current_password: 'nope-nope' });

    expect(wrong.status).toBe(400);
    expect((await addMember(owner.email, 'viewer')).status).toBe(409);
});

test('another account cannot remove a member', async () => {
    const other = await createUser();
    const [member] = (await request(app).get('/api/account/team').set(ownerAuth)).body;

    const response = await request(app).delete(`/api/account/team/${member.id}`).set(authHeader(other.token));

    expect(response.status).toBe(404);
});

test('a member changing their password keeps their role', async () => {
    await addMember('change@test.dev', 'viewer');
    const viewer = await signIn('change@test.dev');

    const changed = await request(app).post('/api/account/password').set(viewer)
        .send({ current_password: 'member-pass-1', new_password: 'member-pass-2' });

    expect(changed.status).toBe(200);
    const claims = JSON.parse(Buffer.from(changed.body.token.split('.')[1], 'base64url'));
    expect(claims.role).toBe('viewer');
});

test('the public demo login cannot be changed or deleted', async () => {
    process.env.DEMO_VIEWER_EMAIL = 'viewer@test.dev';
    const viewer = await signIn('viewer@test.dev');

    const changed = await request(app).post('/api/account/password').set(viewer)
        .send({ current_password: 'member-pass-1', new_password: 'member-pass-2' });
    const deleted = await request(app).delete('/api/account').set(viewer).send({ password: 'member-pass-1' });

    expect(changed.status).toBe(403);
    expect(deleted.status).toBe(403);
});

test('removing a member ends their session', async () => {
    await addMember('gone@test.dev', 'viewer');
    const gone = await signIn('gone@test.dev');
    const members = (await request(app).get('/api/account/team').set(ownerAuth)).body;
    const { id } = members.find((member) => member.email === 'gone@test.dev');

    expect((await request(app).delete(`/api/account/team/${id}`).set(ownerAuth)).status).toBe(204);
    expect((await request(app).get('/api/hosts').set(gone)).status).toBe(401);
});

test('a member deleting their login keeps the team data', async () => {
    const editor = await signIn('editor@test.dev');
    const response = await request(app).delete('/api/account').set(editor).send({ password: 'member-pass-1' });

    expect(response.status).toBe(200);
    expect((await request(app).get(`/api/hosts/${hostId}`).set(ownerAuth)).status).toBe(200);
});
