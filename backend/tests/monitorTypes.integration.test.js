const {
    app,
    pool,
    resetDb,
    createUser,
    authHeader,
    request
} = require('./helpers');

beforeAll(async () => {
    await resetDb();
});

afterAll(async () => {
    await pool.end();
});

async function createMonitor(token, name = 'crud-test-monitor') {
    const response = await request(app)
        .post('/api/monitors')
        .set(authHeader(token))
        .send({
            name,
            url: 'https://example.com',
            interval_seconds: 60,
            tags: ['env:test']
        });

    expect(response.status).toBe(201);
    return response.body;
}

// Phase E: DNS monitor creation and validation
test('owner can create a DNS monitor with a valid hostname and record type', async () => {
    const user = await createUser();

    const response = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'dns-integration-test',
            monitor_type: 'DNS',
            dns_hostname: 'example.com',
            dns_record_type: 'A',
            interval_seconds: 60,
            tags: ['env:test']
        });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
        name: 'dns-integration-test',
        monitor_type: 'DNS',
        dns_hostname: 'example.com',
        dns_record_type: 'A',
        url: 'dns://example.com/A',
        interval_seconds: 60,
        tcp_host: null,
        tcp_port: null
    });
});

test('DNS monitor creation stores expected values', async () => {
    const user = await createUser();

    const response = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'dns-expected-create-test',
            monitor_type: 'DNS',
            dns_hostname: 'example.com',
            dns_record_type: 'A',
            dns_expected_values: ['93.184.216.34', '1.2.3.4'],
            interval_seconds: 60
        });

    expect(response.status).toBe(201);
    expect(response.body.dns_expected_values).toEqual([
        '93.184.216.34',
        '1.2.3.4'
    ]);
});

test('DNS monitor creation rejects invalid expected values', async () => {
    const user = await createUser();

    const response = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'dns-invalid-expected-test',
            monitor_type: 'DNS',
            dns_hostname: 'example.com',
            dns_record_type: 'A',
            dns_expected_values: ['not-an-ip-address'],
            interval_seconds: 60
        });

    expect(response.status).toBe(400);
});

test('DNS monitor update stores expected values and preserves them when omitted', async () => {
    const user = await createUser();

    const created = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'dns-expected-update-test',
            monitor_type: 'DNS',
            dns_hostname: 'example.com',
            dns_record_type: 'A',
            dns_expected_values: ['93.184.216.34'],
            interval_seconds: 60
        });

    expect(created.status).toBe(201);

    const updated = await request(app)
        .patch(`/api/monitors/${created.body.id}`)
        .set(authHeader(user.token))
        .send({
            dns_expected_values: ['1.1.1.1', '8.8.8.8']
        });

    expect(updated.status).toBe(200);
    expect(updated.body.dns_expected_values).toEqual([
        '1.1.1.1',
        '8.8.8.8'
    ]);

    const preserved = await request(app)
        .patch(`/api/monitors/${created.body.id}`)
        .set(authHeader(user.token))
        .send({ dns_hostname: 'example.org' });

    expect(preserved.status).toBe(200);
    expect(preserved.body.dns_expected_values).toEqual([
        '1.1.1.1',
        '8.8.8.8'
    ]);
});

test('DNS monitor rejects retained expected values incompatible with a changed record type', async () => {
    const user = await createUser();

    const created = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'dns-record-type-change-test',
            monitor_type: 'DNS',
            dns_hostname: 'example.com',
            dns_record_type: 'A',
            dns_expected_values: ['93.184.216.34'],
            interval_seconds: 60
        });

    expect(created.status).toBe(201);

    const response = await request(app)
        .patch(`/api/monitors/${created.body.id}`)
        .set(authHeader(user.token))
        .send({ dns_record_type: 'AAAA' });

    expect(response.status).toBe(400);
});

test('HTTP monitor update rejects DNS expected values', async () => {
    const user = await createUser();
    const monitor = await createMonitor(user.token);

    const response = await request(app)
        .patch(`/api/monitors/${monitor.id}`)
        .set(authHeader(user.token))
        .send({ dns_expected_values: ['93.184.216.34'] });

    expect(response.status).toBe(400);
});
test('DNS monitor creation rejects localhost', async () => {
    const user = await createUser();

    const response = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'dns-localhost-test',
            monitor_type: 'DNS',
            dns_hostname: 'localhost',
            dns_record_type: 'A',
            interval_seconds: 60
        });

    expect(response.status).toBe(400);
});

test('DNS monitor creation rejects an unsupported record type', async () => {
    const user = await createUser();

    const response = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'dns-invalid-record-test',
            monitor_type: 'DNS',
            dns_hostname: 'example.com',
            dns_record_type: 'INVALID',
            interval_seconds: 60
        });

    expect(response.status).toBe(400);
});

// Phase E: DNS monitor update regression tests
test('owner can update a DNS monitor hostname and record type', async () => {
    const user = await createUser();

    const created = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'dns-update-test',
            monitor_type: 'DNS',
            dns_hostname: 'example.com',
            dns_record_type: 'A',
            interval_seconds: 60
        });

    expect(created.status).toBe(201);

    const response = await request(app)
        .patch(`/api/monitors/${created.body.id}`)
        .set(authHeader(user.token))
        .send({
            dns_hostname: 'example.org',
            dns_record_type: 'AAAA'
        });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
        monitor_type: 'DNS',
        dns_hostname: 'example.org',
        dns_record_type: 'AAAA',
        url: 'dns://example.org/AAAA',
        tcp_host: null,
        tcp_port: null
    });
});

test('DNS monitor update rejects the HTTP URL field', async () => {
    const user = await createUser();

    const created = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'dns-update-url-test',
            monitor_type: 'DNS',
            dns_hostname: 'example.com',
            interval_seconds: 60
        });

    expect(created.status).toBe(201);

    const response = await request(app)
        .patch(`/api/monitors/${created.body.id}`)
        .set(authHeader(user.token))
        .send({ url: 'https://example.org' });

    expect(response.status).toBe(400);
});

test('HTTP monitor update rejects DNS-specific fields', async () => {
    const user = await createUser();
    const monitor = await createMonitor(user.token);

    const response = await request(app)
        .patch(`/api/monitors/${monitor.id}`)
        .set(authHeader(user.token))
        .send({ dns_hostname: 'example.com' });

    expect(response.status).toBe(400);
});

test('new monitors default to a failure threshold of 3', async () => {
    const user = await createUser();
    const monitor = await createMonitor(user.token);

    expect(monitor.failure_threshold).toBe(3);
});

test('monitor can be created with an explicit failure threshold', async () => {
    const user = await createUser();

    const response = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'threshold-monitor',
            url: 'https://example.com',
            failure_threshold: 5
        });

    expect(response.status).toBe(201);
    expect(response.body.failure_threshold).toBe(5);
});

test.each([0, 11, 2.5, '3', null])(
    'create rejects invalid failure_threshold %p',
    async (value) => {
        const user = await createUser();

        const response = await request(app)
            .post('/api/monitors')
            .set(authHeader(user.token))
            .send({
                name: 'bad-threshold',
                url: 'https://example.com',
                failure_threshold: value
            });

        expect(response.status).toBe(400);
        expect(response.body.message).toMatch(/failure_threshold/);
    }
);

test('owner can update failure_threshold and invalid values are rejected', async () => {
    const user = await createUser();
    const monitor = await createMonitor(user.token);

    const ok = await request(app)
        .patch(`/api/monitors/${monitor.id}`)
        .set(authHeader(user.token))
        .send({ failure_threshold: 2 });

    expect(ok.status).toBe(200);
    expect(ok.body.failure_threshold).toBe(2);

    const bad = await request(app)
        .patch(`/api/monitors/${monitor.id}`)
        .set(authHeader(user.token))
        .send({ failure_threshold: 0 });

    expect(bad.status).toBe(400);
});test('creates a heartbeat monitor and returns a one-time token', async () => {
    const user = await createUser();

    const response = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'heartbeat-integration-test',
            monitor_type: 'HEARTBEAT',
            interval_seconds: 60
        });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
        monitor_type: 'HEARTBEAT',
        interval_seconds: 60
    });
    expect(response.body.heartbeat_token).toMatch(/^[a-f0-9]{64}$/);

    const stored = await pool.query(
        `SELECT token_hash
         FROM heartbeat_monitor_secrets
         WHERE monitor_id = $1`,
        [response.body.id]
    );

    const crypto = require('crypto');
    const expectedHash = crypto
        .createHash('sha256')
        .update(response.body.heartbeat_token)
        .digest('hex');

    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0].token_hash.trim()).toBe(expectedHash);
    expect(stored.rows[0].token_hash.trim())
        .not.toBe(response.body.heartbeat_token);
});

test('accepts a heartbeat check-in and updates last_seen_at', async () => {
    const user = await createUser();

    const created = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'heartbeat-checkin-integration-test',
            monitor_type: 'HEARTBEAT',
            interval_seconds: 60
        });

    expect(created.status).toBe(201);
    expect(created.body.heartbeat_token).toMatch(/^[a-f0-9]{64}$/);

    const checkin = await request(app)
        .post(`/api/heartbeat/${created.body.id}`)
        .set('x-heartbeat-token', created.body.heartbeat_token);

    expect(checkin.status).toBe(202);

    const stored = await pool.query(
        `SELECT last_seen_at
         FROM heartbeat_monitor_secrets
         WHERE monitor_id = $1`,
        [created.body.id]
    );

    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0].last_seen_at).not.toBeNull();
});


test('heartbeat token rotation replaces the old token', async () => {
    const user = await createUser();

    const created = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'heartbeat-rotation-test',
            monitor_type: 'HEARTBEAT',
            interval_seconds: 60
        });

    expect(created.status).toBe(201);
    expect(created.body.heartbeat_token).toMatch(/^[a-f0-9]{64}$/);

    const oldToken = created.body.heartbeat_token;

    const rotated = await request(app)
        .post(`/api/monitors/${created.body.id}/heartbeat-token`)
        .set(authHeader(user.token));

    expect(rotated.status).toBe(200);
    expect(rotated.body.heartbeat_token).toMatch(/^[a-f0-9]{64}$/);
    expect(rotated.body.heartbeat_token).not.toBe(oldToken);

    const oldCheckIn = await request(app)
        .post(`/api/heartbeat/${created.body.id}`)
        .set('x-heartbeat-token', oldToken);

    expect(oldCheckIn.status).toBe(401);

    const newCheckIn = await request(app)
        .post(`/api/heartbeat/${created.body.id}`)
        .set('x-heartbeat-token', rotated.body.heartbeat_token);

    expect(newCheckIn.status).toBe(202);
});

test('heartbeat token rotation cannot be performed by another user', async () => {
    const owner = await createUser();
    const otherUser = await createUser();

    const created = await request(app)
        .post('/api/monitors')
        .set(authHeader(owner.token))
        .send({
            name: 'heartbeat-ownership-test',
            monitor_type: 'HEARTBEAT',
            interval_seconds: 60
        });

    expect(created.status).toBe(201);
    const originalToken = created.body.heartbeat_token;

    const attempt = await request(app)
        .post(`/api/monitors/${created.body.id}/heartbeat-token`)
        .set(authHeader(otherUser.token));

    expect(attempt.status).toBe(404);

    const checkIn = await request(app)
        .post(`/api/heartbeat/${created.body.id}`)
        .set('x-heartbeat-token', originalToken);

    expect(checkIn.status).toBe(202);
});


test('heartbeat monitor stores the default grace period', async () => {
    const user = await createUser();

    const response = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'heartbeat-default-grace',
            monitor_type: 'HEARTBEAT',
            interval_seconds: 60
        });

    expect(response.status).toBe(201);
    expect(response.body.heartbeat_grace_seconds).toBe(60);
});

test('heartbeat monitor accepts a custom grace period', async () => {
    const user = await createUser();

    const response = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'heartbeat-custom-grace',
            monitor_type: 'HEARTBEAT',
            interval_seconds: 60,
            heartbeat_grace_seconds: 180
        });

    expect(response.status).toBe(201);
    expect(response.body.heartbeat_grace_seconds).toBe(180);
});

test.each([-1, 1.5, 86401])(
    'rejects invalid heartbeat grace period: %s',
    async (graceSeconds) => {
        const user = await createUser();

        const response = await request(app)
            .post('/api/monitors')
            .set(authHeader(user.token))
            .send({
                name: 'heartbeat-invalid-grace',
                monitor_type: 'HEARTBEAT',
                interval_seconds: 60,
                heartbeat_grace_seconds: graceSeconds
            });

        expect(response.status).toBe(400);
    }
);

test('updates heartbeat grace period without changing its URL or token', async () => {
    const user = await createUser();

    const created = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'heartbeat-update-grace',
            monitor_type: 'HEARTBEAT',
            interval_seconds: 60
        });

    expect(created.status).toBe(201);

    const updated = await request(app)
        .patch(`/api/monitors/${created.body.id}`)
        .set(authHeader(user.token))
        .send({ heartbeat_grace_seconds: 240 });

    expect(updated.status).toBe(200);
    expect(updated.body.heartbeat_grace_seconds).toBe(240);
    expect(updated.body.url).toBe(created.body.url);

    const checkin = await request(app)
        .post(`/api/heartbeat/${created.body.id}`)
        .set('x-heartbeat-token', created.body.heartbeat_token);

    expect(checkin.status).toBe(202);
});

test('rejects heartbeat grace period on non-heartbeat monitors', async () => {
    const user = await createUser();

    const created = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'http-grace-rejection',
            url: 'https://example.com'
        });

    expect(created.status).toBe(201);

    const updated = await request(app)
        .patch(`/api/monitors/${created.body.id}`)
        .set(authHeader(user.token))
        .send({ heartbeat_grace_seconds: 120 });

    expect(updated.status).toBe(400);
});


test('monitor creation stores default SLO configuration', async () => {
    const user = await createUser();
    const monitor = await createMonitor(user.token, 'slo-defaults');

    expect(Number(monitor.slo_target_percent)).toBe(99.9);
    expect(monitor.slo_window_days).toBe(30);
});

test('monitor creation stores custom SLO configuration', async () => {
    const user = await createUser();

    const response = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'slo-custom',
            url: 'https://example.com',
            slo_target_percent: 99.5,
            slo_window_days: 7
        });

    expect(response.status).toBe(201);
    expect(Number(response.body.slo_target_percent)).toBe(99.5);
    expect(response.body.slo_window_days).toBe(7);
});

test('monitor update stores SLO settings and preserves omitted values', async () => {
    const user = await createUser();
    const created = await createMonitor(user.token, 'slo-update');

    const targetUpdate = await request(app)
        .patch(`/api/monitors/${created.id}`)
        .set(authHeader(user.token))
        .send({ slo_target_percent: 99.5 });

    expect(targetUpdate.status).toBe(200);
    expect(Number(targetUpdate.body.slo_target_percent)).toBe(99.5);
    expect(targetUpdate.body.slo_window_days).toBe(30);

    const windowUpdate = await request(app)
        .patch(`/api/monitors/${created.id}`)
        .set(authHeader(user.token))
        .send({ slo_window_days: 7 });

    expect(windowUpdate.status).toBe(200);
    expect(Number(windowUpdate.body.slo_target_percent)).toBe(99.5);
    expect(windowUpdate.body.slo_window_days).toBe(7);
});

test.each([
    ['target below minimum', { slo_target_percent: 89.99 }],
    ['target above maximum', { slo_target_percent: 100.01 }],
    ['target with excessive precision', { slo_target_percent: 99.999 }],
    ['window below minimum', { slo_window_days: 0 }],
    ['window above maximum', { slo_window_days: 366 }],
    ['fractional window', { slo_window_days: 1.5 }]
])('monitor creation rejects invalid SLO settings: %s', async (_description, settings) => {
    const user = await createUser();

    const response = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'invalid-slo-create',
            url: 'https://example.com',
            ...settings
        });

    expect(response.status).toBe(400);
});

test.each([
    ['target below minimum', { slo_target_percent: 89.99 }],
    ['target above maximum', { slo_target_percent: 100.01 }],
    ['target with excessive precision', { slo_target_percent: 99.999 }],
    ['window below minimum', { slo_window_days: 0 }],
    ['window above maximum', { slo_window_days: 366 }],
    ['fractional window', { slo_window_days: 1.5 }]
])('monitor update rejects invalid SLO settings: %s', async (_description, settings) => {
    const user = await createUser();
    const monitor = await createMonitor(user.token, 'invalid-slo-update');

    const response = await request(app)
        .patch(`/api/monitors/${monitor.id}`)
        .set(authHeader(user.token))
        .send(settings);

    expect(response.status).toBe(400);
});
