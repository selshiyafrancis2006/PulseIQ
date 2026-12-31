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
    test('account deletion clears historical user references without deleting another users records', async () => {
        const user = await createUser();
        const other = await createUser();

        const host = await pool.query(
            `INSERT INTO hosts (name, api_key_hash, user_id)
             VALUES ('historical-host', 'historical-key', $1)
             RETURNING id`,
            [other.id]
        );

        const alert = await pool.query(
            `INSERT INTO alerts (metric_name, metric_value, host_id)
             VALUES ('cpu_usage', 75, $1)
             RETURNING id`,
            [host.rows[0].id]
        );

        const event = await pool.query(
            `INSERT INTO alert_events
                (alert_id, host_id, event_type, user_id, note)
             VALUES ($1, $2, 'acknowledge', $3, 'Historical acknowledgement')
             RETURNING id`,
            [alert.rows[0].id, host.rows[0].id, user.id]
        );

        const anomaly = await pool.query(
            `INSERT INTO anomalies
                (host_id, metric_name, value, baseline_mean,
                 baseline_stddev, deviation_score, status,
                 status_updated_by)
             VALUES ($1, 'cpu_usage', 95, 40, 5, 11,
                     'acknowledged', $2)
             RETURNING id`,
            [host.rows[0].id, user.id]
        );

        const deleted = await api(user, 'delete', '/api/account', {
            password: 'password123'
        });

        expect(deleted.status).toBe(200);

        const survivingEvent = await pool.query(
            'SELECT user_id, note FROM alert_events WHERE id = $1',
            [event.rows[0].id]
        );
        expect(survivingEvent.rows).toEqual([{
            user_id: null,
            note: 'Historical acknowledgement'
        }]);

        const survivingAnomaly = await pool.query(
            'SELECT status_updated_by, status FROM anomalies WHERE id = $1',
            [anomaly.rows[0].id]
        );
        expect(survivingAnomaly.rows).toEqual([{
            status_updated_by: null,
            status: 'acknowledged'
        }]);

        expect((await pool.query(
            'SELECT id FROM hosts WHERE id = $1',
            [host.rows[0].id]
        )).rows).toHaveLength(1);

        expect((await pool.query(
            'SELECT id FROM alerts WHERE id = $1',
            [alert.rows[0].id]
        )).rows).toHaveLength(1);

        expect((await get(other)).status).toBe(200);
    });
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

    test('deleting an account needs the password, cascades owned data and preserves other users', async () => {
        const user = await createUser();
        const other = await createUser();

        const host = await pool.query(
            `INSERT INTO hosts (name, api_key_hash, user_id)
         VALUES ('owned-host', 'owned-key-hash', $1) RETURNING id`,
            [user.id]
        );

        const otherHost = await pool.query(
            `INSERT INTO hosts (name, api_key_hash, user_id)
         VALUES ('other-host', 'other-key-hash', $1) RETURNING id`,
            [other.id]
        );

        const ownedAlert = await pool.query(
            `INSERT INTO alerts (metric_name, metric_value, host_id, acknowledged_at, acknowledged_by)
         VALUES ('cpu_usage', 99, $1, NOW(), $2) RETURNING id`,
            [host.rows[0].id, user.id]
        );

        const otherAlert = await pool.query(
            `INSERT INTO alerts (metric_name, metric_value, host_id, acknowledged_at, acknowledged_by)
         VALUES ('cpu_usage', 80, $1, NOW(), $2) RETURNING id`,
            [otherHost.rows[0].id, user.id]
        );

        const dashboard = await pool.query(
            `INSERT INTO dashboards (user_id, name)
         VALUES ($1, 'Owned dashboard') RETURNING id`,
            [user.id]
        );

        await pool.query(
            `INSERT INTO monitors (name, url, user_id)
         VALUES ('owned-monitor', 'https://example.com', $1)`,
            [user.id]
        );

        await pool.query(
            `INSERT INTO logs (level, message, user_id)
         VALUES ('INFO', 'owned log', $1)`,
            [user.id]
        );

        const schedule = await pool.query(
            `INSERT INTO maintenance_schedules
            (user_id, weekdays, start_time, duration_minutes, timezone)
         VALUES ($1, ARRAY[1]::smallint[], '10:00', 60, 'UTC')
         RETURNING id`,
            [user.id]
        );

        const historicalWindow = await pool.query(
            `INSERT INTO maintenance_windows
            (user_id, reason, starts_at, ends_at, ended_by)
         VALUES ($1, 'Other user historical window', NOW(),
                 NOW() + INTERVAL '1 hour', $2)
         RETURNING id`,
            [other.id, user.id]
        );

        expect((await api(user, 'delete', '/api/account', {
            password: 'nope'
        })).status).toBe(400);

        expect((await pool.query(
            'SELECT id FROM users WHERE id = $1', [user.id]
        )).rows).toHaveLength(1);

        expect((await api(user, 'delete', '/api/account', {
            password: 'password123'
        })).status).toBe(200);

        for (const [table, column, value] of [
            ['users', 'id', user.id],
            ['hosts', 'id', host.rows[0].id],
            ['monitors', 'user_id', user.id],
            ['alerts', 'id', ownedAlert.rows[0].id],
            ['logs', 'user_id', user.id],
            ['dashboards', 'id', dashboard.rows[0].id],
            ['maintenance_schedules', 'id', schedule.rows[0].id]
        ]) {
            const result = await pool.query(
                `SELECT 1 FROM ${table} WHERE ${column} = $1`,
                [value]
            );
            expect(result.rows).toHaveLength(0);
        }

        const survivingAlert = await pool.query(
            'SELECT acknowledged_by FROM alerts WHERE id = $1',
            [otherAlert.rows[0].id]
        );
        expect(survivingAlert.rows).toEqual([{ acknowledged_by: null }]);

        const survivingWindow = await pool.query(
            'SELECT user_id, ended_by FROM maintenance_windows WHERE id = $1',
            [historicalWindow.rows[0].id]
        );
        expect(survivingWindow.rows).toEqual([{
            user_id: other.id,
            ended_by: null
        }]);

        expect((await pool.query(
            'SELECT id FROM hosts WHERE id = $1', [otherHost.rows[0].id]
        )).rows).toHaveLength(1);

        expect((await pool.query(
            'SELECT id FROM users WHERE id = $1', [other.id]
        )).rows).toHaveLength(1);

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
