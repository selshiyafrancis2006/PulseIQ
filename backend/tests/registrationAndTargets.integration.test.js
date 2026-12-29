const request = require('supertest');
const { app } = require('../src/app');
const pool = require('../src/config/db');
const { resetDb, createUser } = require('./helpers');

beforeEach(resetDb);
afterEach(() => delete process.env.ALLOW_REGISTRATION);
afterAll(() => pool.end());

const signUp = () => request(app)
    .post('/api/auth/register')
    .send({ email: 'new@example.com', password: 'Str0ng!pass123' });

test('registration is open by default', async () => {
    const status = await request(app).get('/api/auth/registration');

    expect(status.body).toEqual({ open: true });
    expect((await signUp()).status).toBe(200);
});

test('ALLOW_REGISTRATION=false refuses new accounts', async () => {
    process.env.ALLOW_REGISTRATION = 'false';

    const status = await request(app).get('/api/auth/registration');
    const res = await signUp();

    expect(status.body).toEqual({ open: false });
    expect(res.status).toBe(403);
    expect((await pool.query('SELECT 1 FROM users')).rows).toHaveLength(0);
});

test.each([
    'http://127.0.0.1/',
    'http://169.254.169.254/',
    'http://10.0.0.5/',
    'http://localhost:5000/'
])('refuses %s on create and update', async (url) => {
    const { token } = await createUser();
    const auth = { Authorization: `Bearer ${token}` };

    const refused = await request(app).post('/api/monitors').set(auth)
        .send({ name: 'm', url });
    expect(refused.status).toBe(400);

    const created = await request(app).post('/api/monitors').set(auth)
        .send({ name: 'm', url: 'https://93.184.215.14/' });
    expect(created.status).toBe(201);

    const update = await request(app).patch(`/api/monitors/${created.body.id}`).set(auth)
        .send({ url });
    expect(update.status).toBe(400);
});
