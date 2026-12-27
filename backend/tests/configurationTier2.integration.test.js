jest.mock('nodemailer', () => ({ createTransport: jest.fn() }));

const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const nodemailer = require('nodemailer');

const { app, pool, request, resetDb, createUser, authHeader } = require('./helpers');
const JWT_SECRET = require('../src/config/jwt');
const { notifyUser } = require('../src/services/notification.service');

const sendMail = jest.fn();
const migration = fs.readFileSync(
    path.join(__dirname, '../migrations/20261228_configuration_tier2.sql'),
    'utf8'
);

beforeEach(async () => {
    await resetDb();
    process.env.SMTP_HOST = 'smtp.test.invalid';
    process.env.SMTP_FROM = 'pulseiq@test.invalid';
    sendMail.mockReset().mockResolvedValue({});
    nodemailer.createTransport.mockReturnValue({ sendMail, close: jest.fn() });
});

afterAll(async () => {
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_FROM;
    await pool.end();
});

const login = (email, password) =>
    request(app).post('/api/auth/login').send({ email, password });
const register = (email, password = 'password123') =>
    request(app).post('/api/auth/register').send({ email, password });
const get = (user) => request(app).get('/api/configuration').set(authHeader(user.token));
const api = (user, method, url, body) =>
    request(app)[method](url).set(authHeader(user.token)).send(body);
const channels = '/api/notification-channels';
const lastCode = () => sendMail.mock.calls.at(-1)[0].text.match(/Verification code: (\d{6})/)[1];

describe('accounts', () => {
    test('changing the password signs out older sessions only', async () => {
        const user = await createUser();
        // A token from before session versions existed.
        const legacy = { token: jwt.sign({ id: user.id, email: user.email }, JWT_SECRET) };
        expect((await get(legacy)).status).toBe(200);

        const wrong = await api(user, 'post', '/api/account/password',
            { current_password: 'nope', new_password: 'new-password-1' });
        expect(wrong.status).toBe(400);

        const changed = await api(user, 'post', '/api/account/password',
            { current_password: 'password123', new_password: 'new-password-1' });
        expect(changed.status).toBe(200);

        expect((await get(user)).status).toBe(401);
        expect((await get(legacy)).status).toBe(401);
        expect((await get(changed.body)).status).toBe(200);
        expect((await login(user.email, 'password123')).status).toBe(401);
        expect((await login(user.email, 'new-password-1')).status).toBe(200);
    });

    test('emails are validated, lowercased and matched in any case', async () => {
        expect((await register('not-an-email')).status).toBe(400);
        expect((await register('  Mixed@Test.DEV ')).body.email).toBe('mixed@test.dev');
        expect((await register('MIXED@test.dev')).body.error).toBe('Email already registered');
        expect((await login('Mixed@test.dev', 'password123')).status).toBe(200);
    });

    test('keeps old duplicate accounts apart and lowercases the rest', async () => {
        for (const [email, password] of [
            ['Dup@test.dev', 'first-pass'],
            ['dup@test.dev', 'second-pass'],
            ['Solo@Test.dev', 'solo-pass']
        ]) {
            await pool.query('INSERT INTO users (email, password) VALUES ($1, $2)',
                [email, await bcrypt.hash(password, 4)]);
        }

        await pool.query(migration);

        const stored = await pool.query('SELECT email FROM users ORDER BY id');
        expect(stored.rows.map((row) => row.email))
            .toEqual(['Dup@test.dev', 'dup@test.dev', 'solo@test.dev']);
        expect((await login('Dup@test.dev', 'first-pass')).status).toBe(200);
        expect((await login('dup@test.dev', 'second-pass')).status).toBe(200);
        expect((await login('DUP@test.dev', 'first-pass')).status).toBe(401);
    });

    test('a failure while creating default rules leaves no account behind', async () => {
        await pool.query(`
            CREATE FUNCTION fail_rule() RETURNS trigger LANGUAGE plpgsql
              AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$;
            CREATE TRIGGER fail_rule BEFORE INSERT ON alert_rules
              FOR EACH ROW EXECUTE FUNCTION fail_rule();`);
        const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});

        try {
            expect((await register('half@test.dev')).status).toBe(500);
        } finally {
            await pool.query('DROP TRIGGER fail_rule ON alert_rules; DROP FUNCTION fail_rule();');
            quiet.mockRestore();
        }

        expect((await pool.query('SELECT * FROM users')).rows).toHaveLength(0);
    });

    test('deleting an account needs the password and removes only its data', async () => {
        const user = await createUser();
        const other = await createUser();
        const host = await pool.query(
            `INSERT INTO hosts (name, api_key_hash, user_id) VALUES ('h', 'x', $1) RETURNING id`,
            [user.id]
        );
        await pool.query(
            `INSERT INTO alerts (metric_name, metric_value, host_id, acknowledged_at, acknowledged_by)
             VALUES ('cpu_usage', 99, $1, NOW(), $2)`,
            [host.rows[0].id, user.id]
        );
        await pool.query(`INSERT INTO monitors (name, url, user_id) VALUES ('m', 'https://example.com', $1)`, [user.id]);
        await pool.query(`INSERT INTO logs (level, message, user_id) VALUES ('INFO', 'x', $1)`, [user.id]);

        expect((await api(user, 'delete', '/api/account', { password: 'nope' })).status).toBe(400);
        expect((await api(user, 'delete', '/api/account', { password: 'password123' })).status).toBe(200);

        for (const table of ['users', 'hosts', 'monitors', 'alerts', 'logs']) {
            const column = table === 'users' ? 'id' : table === 'alerts' ? 'host_id' : 'user_id';
            const value = table === 'alerts' ? host.rows[0].id : user.id;
            const left = await pool.query(`SELECT 1 FROM ${table} WHERE ${column} = $1`, [value]);
            expect([table, left.rows.length]).toEqual([table, 0]);
        }

        expect((await get(user)).status).toBe(401);
        expect((await get(other)).status).toBe(200);
    });
});

describe('channels', () => {
    const addEmail = (user) =>
        api(user, 'post', channels, { type: 'email', name: 'Ops', email: 'ops@example.com' });
    const event = { type: 'TEST', monitor: { id: 0, name: 'm', url: '' } };

    test('an address receives alerts only after it is verified', async () => {
        const user = await createUser();
        const created = await addEmail(user);
        const url = `${channels}/${created.body.id}`;

        expect(created.body.verified).toBe(false);
        expect(await notifyUser(user.id, event)).toEqual([]);
        expect((await api(user, 'post', `${url}/test`)).status).toBe(400);
        expect((await api(user, 'post', `${url}/verify`, { code: 'abc' })).status).toBe(400);

        const verified = await api(user, 'post', `${url}/verify`, { code: lastCode() });
        expect(verified.body.verified).toBe(true);
        expect(await notifyUser(user.id, event)).toHaveLength(1);

        const moved = await api(user, 'patch', url, { email: 'new@example.com' });
        expect(moved.body).toMatchObject({ verified: false, last_delivery_at: null });
    });

    test('a code stops working after five wrong guesses', async () => {
        const user = await createUser();
        const created = await addEmail(user);
        const url = `${channels}/${created.body.id}/verify`;
        const code = lastCode();
        const wrong = code === '000000' ? '111111' : '000000';

        for (let i = 0; i < 5; i += 1) await api(user, 'post', url, { code: wrong });

        expect((await api(user, 'post', url, { code })).status).toBe(400);
    });

    test('shows the last delivery and its error', async () => {
        const user = await createUser();
        const created = await addEmail(user);
        await api(user, 'post', `${channels}/${created.body.id}/verify`, { code: lastCode() });
        const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});

        sendMail.mockRejectedValueOnce(new Error('mailbox full'));
        await notifyUser(user.id, event);
        quiet.mockRestore();

        let listed = (await api(user, 'get', channels)).body[0];
        expect(listed).toMatchObject({ last_delivery_ok: false, last_delivery_error: 'mailbox full' });

        await notifyUser(user.id, event);
        listed = (await api(user, 'get', channels)).body[0];
        expect(listed).toMatchObject({ last_delivery_ok: true, last_delivery_error: null });
    });

    test('email is refused and reported as off without SMTP', async () => {
        const user = await createUser();
        delete process.env.SMTP_HOST;

        expect((await addEmail(user)).status).toBe(400);
        expect((await get(user)).body.email_enabled).toBe(false);
    });

    test('running the migration again verifies nothing', async () => {
        const user = await createUser();
        await addEmail(user);

        await pool.query(migration);

        expect((await api(user, 'get', channels)).body[0].verified).toBe(false);
    });
});
