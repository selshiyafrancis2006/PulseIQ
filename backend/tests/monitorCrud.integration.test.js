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


test('HTTP monitor creation stores default request settings', async () => {
    const user = await createUser();
    const monitor = await createMonitor(user.token);

    expect(monitor).toMatchObject({
        method: 'GET',
        headers: {},
        body: null,
        timeout_ms: 10000
    });
});

test('HTTP monitor creation stores custom request settings', async () => {
    const user = await createUser();

    const response = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'custom-http-settings',
            url: 'https://example.com',
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Monitor-Test': 'pulseiq'
            },
            body: '{"check":true}',
            timeout_ms: 5000
        });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Monitor-Test': 'pulseiq'
        },
        body: '{"check":true}',
        timeout_ms: 5000
    });
});

test('stores expected response validation settings', async () => {
    const user = await createUser();

    const response = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'expected-response-settings',
            url: 'https://example.com',
            expected_status_codes: [200, 204],
            expected_keyword: 'healthy',
            max_response_time_ms: 1500
        });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
        expected_status_codes: [200, 204],
        expected_keyword: 'healthy',
        max_response_time_ms: 1500
    });
});

test('updates expected response settings and clears them with null', async () => {
    const user = await createUser();

    const created = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'expected-response-update',
            url: 'https://example.com',
            expected_status_codes: [200, 204],
            expected_keyword: 'healthy',
            max_response_time_ms: 1500
        });

    expect(created.status).toBe(201);

    const updated = await request(app)
        .patch(`/api/monitors/${created.body.id}`)
        .set(authHeader(user.token))
        .send({
            expected_status_codes: [200],
            expected_keyword: null,
            max_response_time_ms: null
        });

    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({
        expected_status_codes: [200],
        expected_keyword: null,
        max_response_time_ms: null
    });
});
test('HTTP monitor partial update preserves other request settings', async () => {
    const user = await createUser();

    const created = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'partial-http-settings',
            url: 'https://example.com',
            method: 'POST',
            headers: { 'X-Monitor-Test': 'original' },
            body: '{"original":true}',
            timeout_ms: 5000
        });

    expect(created.status).toBe(201);

    const updated = await request(app)
        .patch(`/api/monitors/${created.body.id}`)
        .set(authHeader(user.token))
        .send({ timeout_ms: 8000 });

    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({
        method: 'POST',
        headers: { 'X-Monitor-Test': 'original' },
        body: '{"original":true}',
        timeout_ms: 8000
    });
});


test.each([
    ['unsupported method', { method: 'TRACE' }],
    ['non-string method', { method: 123 }],
    ['array headers', { headers: [] }],
    ['non-string header value', { headers: { 'X-Test': 123 } }],
    ['newline in header value', { headers: { 'X-Test': 'safe\r\nInjected: yes' } }],
    ['forbidden Host header', { headers: { Host: 'example.com' } }],
    ['non-string body', { body: { check: true } }],
    ['body larger than 1 MB', { body: 'x'.repeat(1_000_001) }],
    ['timeout below minimum', { timeout_ms: 0 }],
    ['timeout above maximum', { timeout_ms: 30001 }],
    ['fractional timeout', { timeout_ms: 1500.5 }],
    ['string timeout', { timeout_ms: '5000' }]
])('rejects invalid HTTP settings: %s', async (_description, settings) => {
    const user = await createUser();
    const token = authHeader(user.token);
    const response = await request(app)
        .post('/api/monitors')
        .set(token)
        .send({
            name: 'invalid-http-settings',
            url: 'https://example.com',
            ...settings
        });

    expect(response.status).toBe(400);
});

test.each([
    ['empty array', []],
    ['status below 100', [99]],
    ['status above 599', [600]],
    ['fractional status', [200.5]],
    ['string status', ['200']],
    ['duplicate statuses', [200, 200]],
    ['more than 20 statuses', Array.from({ length: 21 }, (_, i) => 200 + i)]
])('rejects invalid expected_status_codes on create: %s', async (_caseName, codes) => {
    const user = await createUser();

    const response = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'invalid-expected-status-codes',
            url: 'https://example.com',
            expected_status_codes: codes
        });

    expect(response.status).toBe(400);
});

test.each([
    ['expected_status_codes', { expected_status_codes: [200, 200] }],
    ['expected_keyword', { expected_keyword: '   ' }],
    ['max_response_time_ms', { max_response_time_ms: 0 }]
])('rejects invalid %s on update', async (_field, settings) => {
    const user = await createUser();
    const monitor = await createMonitor(user.token);

    const response = await request(app)
        .patch(`/api/monitors/${monitor.id}`)
        .set(authHeader(user.token))
        .send(settings);

    expect(response.status).toBe(400);
});
test.each([
    ['TCP', {
        monitor_type: 'TCP',
        tcp_host: '8.8.8.8',
        tcp_port: 443
    }],
    ['DNS', {
        monitor_type: 'DNS',
        dns_hostname: 'example.com',
        dns_record_type: 'A'
    }]
])('rejects HTTP settings when creating a %s monitor', async (_type, monitorFields) => {
    const user = await createUser();
    const token = authHeader(user.token);

    const response = await request(app)
        .post('/api/monitors')
        .set(token)
        .send({
            name: 'non-http-with-http-settings',
            ...monitorFields,
            method: 'POST'
        });

    expect(response.status).toBe(400);
});

test.each([
    ['TCP', {
        monitor_type: 'TCP',
        tcp_host: '8.8.8.8',
        tcp_port: 443
    }],
    ['DNS', {
        monitor_type: 'DNS',
        dns_hostname: 'example.com',
        dns_record_type: 'A'
    }]
])('rejects expected response settings when updating a %s monitor', async (_type, fields) => {
    const user = await createUser();

    const created = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'non-http-update-test',
            ...fields
        });

    expect(created.status).toBe(201);

    const response = await request(app)
        .patch(`/api/monitors/${created.body.id}`)
        .set(authHeader(user.token))
        .send({ expected_status_codes: [200] });

    expect(response.status).toBe(400);
});
test.each([
    ['below minimum', 999],
    ['above maximum', 30001],
    ['fractional', 1500.5],
    ['string', '5000']
])('rejects TCP timeout on creation when it is %s', async (_case, timeoutMs) => {
    const user = await createUser();

    const response = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'tcp-invalid-timeout',
            monitor_type: 'TCP',
            tcp_host: '1.1.1.1',
            tcp_port: 443,
            timeout_ms: timeoutMs
        });

    expect(response.status).toBe(400);
});

test.each([
    ['below minimum', 999],
    ['above maximum', 30001],
    ['fractional', 1500.5],
    ['string', '5000']
])('rejects TCP timeout on update when it is %s', async (_case, timeoutMs) => {
    const user = await createUser();

    const created = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'tcp-invalid-timeout-update',
            monitor_type: 'TCP',
            tcp_host: '1.1.1.1',
            tcp_port: 443
        });

    expect(created.status).toBe(201);

    const response = await request(app)
        .patch(`/api/monitors/${created.body.id}`)
        .set(authHeader(user.token))
        .send({ timeout_ms: timeoutMs });

    expect(response.status).toBe(400);
});

test.each([
    ['DNS', {
        monitor_type: 'DNS',
        dns_hostname: 'example.com',
        dns_record_type: 'A'
    }],
    ['HEARTBEAT', {
        monitor_type: 'HEARTBEAT'
    }]
])('rejects timeout_ms when creating a %s monitor', async (_type, fields) => {
    const user = await createUser();

    const response = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'unsupported-timeout-create',
            ...fields,
            timeout_ms: 5000
        });

    expect(response.status).toBe(400);
});

test.each([
    ['DNS', {
        monitor_type: 'DNS',
        dns_hostname: 'example.com',
        dns_record_type: 'A'
    }],
    ['HEARTBEAT', {
        monitor_type: 'HEARTBEAT'
    }]
])('rejects timeout_ms when updating a %s monitor', async (_type, fields) => {
    const user = await createUser();

    const created = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'unsupported-timeout-update',
            ...fields
        });

    expect(created.status).toBe(201);

    const response = await request(app)
        .patch(`/api/monitors/${created.body.id}`)
        .set(authHeader(user.token))
        .send({ timeout_ms: 5000 });

    expect(response.status).toBe(400);
});

test('owner can update monitor fields', async () => {
    const user = await createUser();
    const monitor = await createMonitor(user.token);

    const response = await request(app)
        .patch(`/api/monitors/${monitor.id}`)
        .set(authHeader(user.token))
        .send({
            name: 'updated-monitor',
            url: 'https://example.org',
            interval_seconds: 120,
            tags: ['env:prod']
        });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
        id: monitor.id,
        name: 'updated-monitor',
        url: 'https://example.org',
        interval_seconds: 120,
        tags: ['env:prod']
    });
});

test('monitor update rejects an invalid interval', async () => {
    const user = await createUser();
    const monitor = await createMonitor(user.token);

    const response = await request(app)
        .patch(`/api/monitors/${monitor.id}`)
        .set(authHeader(user.token))
        .send({ interval_seconds: 10 });

    expect(response.status).toBe(400);
});

test('owner can pause and resume a monitor', async () => {
    const user = await createUser();
    const monitor = await createMonitor(user.token);

    const pauseResponse = await request(app)
        .patch(`/api/monitors/${monitor.id}/pause`)
        .set(authHeader(user.token));

    expect(pauseResponse.status).toBe(200);
    expect(pauseResponse.body.is_active).toBe(false);

    const resumeResponse = await request(app)
        .patch(`/api/monitors/${monitor.id}/resume`)
        .set(authHeader(user.token));

    expect(resumeResponse.status).toBe(200);
    expect(resumeResponse.body.is_active).toBe(true);
});

test('owner can delete a monitor', async () => {
    const user = await createUser();
    const monitor = await createMonitor(user.token);

    const response = await request(app)
        .delete(`/api/monitors/${monitor.id}`)
        .set(authHeader(user.token));

    expect(response.status).toBe(200);

    const query = await pool.query(
        'SELECT id FROM monitors WHERE id = $1',
        [monitor.id]
    );

    expect(query.rows).toHaveLength(0);
});

test('another user cannot update or delete a monitor', async () => {
    const owner = await createUser();
    const otherUser = await createUser();
    const monitor = await createMonitor(owner.token);

    const updateResponse = await request(app)
        .patch(`/api/monitors/${monitor.id}`)
        .set(authHeader(otherUser.token))
        .send({ name: 'unauthorized-update' });

    expect(updateResponse.status).toBe(404);

    const deleteResponse = await request(app)
        .delete(`/api/monitors/${monitor.id}`)
        .set(authHeader(otherUser.token));

    expect(deleteResponse.status).toBe(404);

    const query = await pool.query(
        'SELECT name FROM monitors WHERE id = $1',
        [monitor.id]
    );

    expect(query.rows[0].name).toBe('crud-test-monitor');
});

test('another user cannot pause or resume a monitor', async () => {
    const owner = await createUser();
    const otherUser = await createUser();
    const monitor = await createMonitor(owner.token);

    const pauseResponse = await request(app)
        .patch(`/api/monitors/${monitor.id}/pause`)
        .set(authHeader(otherUser.token));

    expect(pauseResponse.status).toBe(404);

    const resumeResponse = await request(app)
        .patch(`/api/monitors/${monitor.id}/resume`)
        .set(authHeader(otherUser.token));

    expect(resumeResponse.status).toBe(404);
});

test('owner can fetch monitor details', async () => {
    const user = await createUser();
    const monitor = await createMonitor(user.token, 'detail-test-monitor');

    const response = await request(app)
        .get(`/api/monitors/${monitor.id}`)
        .set(authHeader(user.token));

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
        id: monitor.id,
        name: 'detail-test-monitor',
        url: 'https://example.com'
    });
});

test('monitor detail endpoint validates IDs and enforces ownership', async () => {
    const owner = await createUser();
    const otherUser = await createUser();
    const monitor = await createMonitor(owner.token);

    const invalidResponse = await request(app)
        .get('/api/monitors/not-a-number')
        .set(authHeader(owner.token));
    expect(invalidResponse.status).toBe(400);

    const missingResponse = await request(app)
        .get('/api/monitors/999999999')
        .set(authHeader(owner.token));
    expect(missingResponse.status).toBe(404);

    const forbiddenResponse = await request(app)
        .get(`/api/monitors/${monitor.id}`)
        .set(authHeader(otherUser.token));
    expect(forbiddenResponse.status).toBe(404);
});

// Phase E: TCP monitor creation and validation
test('owner can create a TCP monitor with a validated public IP', async () => {
    const user = await createUser();

    const response = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'tcp-integration-test',
            monitor_type: 'TCP',
            tcp_host: '1.1.1.1',
            tcp_port: 443,
            timeout_ms: 5000,
            interval_seconds: 60,
            tags: ['env:test']
        });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
        name: 'tcp-integration-test',
        monitor_type: 'TCP',
        tcp_host: '1.1.1.1',
        tcp_port: 443,
        url: 'tcp://1.1.1.1:443',
        interval_seconds: 60,
        timeout_ms: 5000,
    });
});

test('TCP monitor creation rejects an invalid port', async () => {
    const user = await createUser();

    const response = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'tcp-invalid-port-test',
            monitor_type: 'TCP',
            tcp_host: '1.1.1.1',
            tcp_port: 70000,
            interval_seconds: 60
        });

    expect(response.status).toBe(400);
});

test('TCP monitor creation rejects a private IP target', async () => {
    const user = await createUser();

    const response = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'tcp-private-ip-test',
            monitor_type: 'TCP',
            tcp_host: '127.0.0.1',
            tcp_port: 443,
            interval_seconds: 60
        });

    expect(response.status).toBe(400);
});

test('HTTP monitor creation defaults monitor_type and TCP fields correctly', async () => {
    const user = await createUser();

    const response = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'http-default-type-test',
            url: 'https://example.com',
            interval_seconds: 60
        });

    expect(response.status).toBe(201);
    expect(response.body.monitor_type).toBe('HTTP');
    expect(response.body.tcp_host).toBeNull();
    expect(response.body.tcp_port).toBeNull();
});

// Phase E: TCP monitor update regression tests
test('owner can update a TCP monitor target', async () => {
    const user = await createUser();

    const created = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'tcp-update-test',
            monitor_type: 'TCP',
            tcp_host: '1.1.1.1',
            tcp_port: 443,
            interval_seconds: 60
        });

    expect(created.status).toBe(201);

    const response = await request(app)
        .patch(`/api/monitors/${created.body.id}`)
        .set(authHeader(user.token))
        .send({ tcp_host: '8.8.8.8', tcp_port: 8443, timeout_ms: 8000 });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
        monitor_type: 'TCP',
        tcp_host: '8.8.8.8',
        tcp_port: 8443,
        url: 'tcp://8.8.8.8:8443',
        timeout_ms: 8000,
    });
});

test('TCP monitor update rejects a private IP target', async () => {
    const user = await createUser();

    const created = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'tcp-update-private-test',
            monitor_type: 'TCP',
            tcp_host: '1.1.1.1',
            tcp_port: 443,
            interval_seconds: 60
        });

    expect(created.status).toBe(201);

    const response = await request(app)
        .patch(`/api/monitors/${created.body.id}`)
        .set(authHeader(user.token))
        .send({ tcp_host: '127.0.0.1' });

    expect(response.status).toBe(400);
});

test('TCP monitor update rejects changes to the HTTP URL field', async () => {
    const user = await createUser();

    const created = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({
            name: 'tcp-update-url-test',
            monitor_type: 'TCP',
            tcp_host: '1.1.1.1',
            tcp_port: 443,
            interval_seconds: 60
        });

    expect(created.status).toBe(201);

    const response = await request(app)
        .patch(`/api/monitors/${created.body.id}`)
        .set(authHeader(user.token))
        .send({ url: 'https://example.com' });

    expect(response.status).toBe(400);
});

test('HTTP monitor update rejects TCP-specific fields', async () => {
    const user = await createUser();
    const monitor = await createMonitor(user.token);

    const response = await request(app)
        .patch(`/api/monitors/${monitor.id}`)
        .set(authHeader(user.token))
        .send({ tcp_host: '1.1.1.1' });

    expect(response.status).toBe(400);
});
