// Starts two real backend processes against the test database, the way two
// containers would run, and checks that they behave as one service.
const { spawn } = require('child_process');
const net = require('net');
const path = require('path');
const { randomUUID } = require('crypto');
const WebSocket = require('ws');
const pool = require('../src/config/db');
const { resetDb } = require('./helpers');

jest.setTimeout(60000);

const SERVER = path.join(__dirname, '..', 'server.js');
const PROMETHEUS_TOKEN = 'cluster-test-prometheus-token';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, message, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
        if (await check().catch(() => false)) return;
        await sleep(100);
    }

    throw new Error(`Timed out waiting for ${message}`);
}

const freePort = () => new Promise((resolve) => {
    const server = net.createServer().listen(0, () => {
        const { port } = server.address();
        server.close(() => resolve(port));
    });
});

async function startInstance(name) {
    const port = await freePort();
    const child = spawn(process.execPath, [SERVER], {
        env: {
            ...process.env,
            NODE_ENV: 'production',
            SHARED_STATE: 'true',
            PORT: String(port),
            INSTANCE_ID: name,
            LOG_FORMAT: 'json',
            JWT_SECRET: 'cluster-test-secret-cluster-test-secret',
            PROMETHEUS_METRICS_TOKEN: PROMETHEUS_TOKEN,
            LOGIN_ATTEMPTS_PER_ACCOUNT: '4'
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });

    const instance = { name, port, child, output: '' };
    child.stdout.on('data', (data) => { instance.output += data; });
    child.stderr.on('data', (data) => { instance.output += data; });
    instance.exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
    instance.url = `http://127.0.0.1:${port}`;

    await waitFor(async () => (await fetch(`${instance.url}/ready`)).ok, `${name} to start`);

    return instance;
}

async function call(instance, method, url, { token, apiKey, body, headers } = {}) {
    const response = await fetch(`${instance.url}${url}`, {
        method,
        headers: {
            ...(body && { 'Content-Type': 'application/json' }),
            ...(token && { Authorization: `Bearer ${token}` }),
            ...(apiKey && { 'X-API-Key': apiKey }),
            ...headers
        },
        body: body && JSON.stringify(body)
    });

    return {
        status: response.status,
        headers: response.headers,
        body: await response.json().catch(() => null)
    };
}

const sample = (cpu, extra = {}) => ({
    sample_id: randomUUID(),
    cpu_usage: cpu,
    memory_usage: 10,
    disk_usage: 10,
    network_in: 1,
    network_out: 1,
    ...extra
});

let a;
let b;
let token;
let host;

beforeAll(async () => {
    await resetDb();
    await pool.query('TRUNCATE rate_limit_hits, job_leases');

    [a, b] = await Promise.all([startInstance('backend-a'), startInstance('backend-b')]);

    const account = { email: 'cluster@test.dev', password: 'password123' };
    token = (await call(a, 'POST', '/api/auth/register', { body: account })).body.token;
    host = (await call(a, 'POST', '/api/hosts/register', { token, body: { name: 'cluster-host' } })).body;

    // One rule, so that the alert counts below are unambiguous.
    await pool.query('DELETE FROM alert_rules');
    const rule = await call(a, 'POST', '/api/alert-rules', {
        token,
        body: { metric_name: 'cpu_usage', operator: '>', threshold: 90, duration: 1, severity: 'warning' }
    });
    expect(rule.status).toBe(201);
});

afterAll(async () => {
    for (const instance of [a, b]) instance?.child.kill('SIGKILL');
    await pool.end();
});

test('a session created on one instance works on the other', async () => {
    const hosts = await call(b, 'GET', '/api/hosts', { token });

    expect(hosts.status).toBe(200);
    expect(hosts.body.map((item) => item.name)).toContain('cluster-host');
});

test('failed sign-ins are counted across instances, not per instance', async () => {
    const attempt = (instance) => call(instance, 'POST', '/api/auth/login', {
        body: { email: 'cluster@test.dev', password: 'wrong-password' }
    });
    const statuses = [];

    for (const instance of [a, b, a, b, a]) statuses.push((await attempt(instance)).status);

    expect(statuses).toEqual([401, 401, 401, 401, 429]);

    const stored = await pool.query('SELECT key FROM rate_limit_hits');
    expect(stored.rows.some((row) => row.key.includes('cluster@test.dev'))).toBe(false);
});

test('a sample sent to one instance reaches a browser connected to the other', async () => {
    const socket = new WebSocket(
        `ws://127.0.0.1:${b.port}/ws?token=${token}&host_id=${host.id}`
    );
    const received = [];
    socket.on('message', (data) => received.push(JSON.parse(data)));
    await new Promise((resolve, reject) => socket.once('open', resolve).once('error', reject));
    // The server checks host ownership after the connection opens.
    await sleep(300);

    await call(a, 'POST', '/api/agent/metrics', { apiKey: host.api_key, body: sample(12) });
    await waitFor(async () => received.length > 0, 'the live update', 5000);
    await sleep(300);

    expect(received).toHaveLength(1);
    expect(Number(received[0].cpu_usage)).toBe(12);
    socket.close();
});

test('the same sample sent to both instances at once is stored once', async () => {
    const payload = sample(20);

    const results = await Promise.all(
        [a, b, a, b].map((instance) =>
            call(instance, 'POST', '/api/agent/metrics', { apiKey: host.api_key, body: payload }))
    );

    expect(results.map((result) => result.status).sort()).toEqual([200, 200, 200, 201]);

    const { rows } = await pool.query(
        'SELECT COUNT(*)::int AS count FROM metrics WHERE sample_id = $1', [payload.sample_id]
    );
    expect(rows[0].count).toBe(1);
});

test('concurrent breaching samples on both instances open one alert', async () => {
    const results = await Promise.all(
        Array.from({ length: 20 }, (_, index) =>
            call(index % 2 ? b : a, 'POST', '/api/agent/metrics', {
                apiKey: host.api_key,
                body: sample(97)
            }))
    );

    expect(results.every((result) => result.status === 201)).toBe(true);

    const { rows } = await pool.query(
        "SELECT COUNT(*)::int AS count FROM alerts WHERE metric_name = 'cpu_usage'"
    );
    expect(rows[0].count).toBe(1);
});

test('requests carry an ID that appears in the JSON logs', async () => {
    const response = await call(a, 'POST', '/api/auth/login', {
        headers: { 'X-Request-ID': 'trace-me-12345678' },
        body: { email: 'nobody@test.dev', password: 'password123' }
    });

    expect(response.headers.get('x-request-id')).toBe('trace-me-12345678');

    const read = () => a.output.split('\n')
        .filter((line) => line.includes('trace-me-12345678'))
        .map((line) => JSON.parse(line));
    await waitFor(async () => read().some((line) => line.path), 'the access log', 5000);
    const lines = read();

    // The error logged by the controller and the access line share the ID.
    expect(lines.some((line) => line.level === 'error')).toBe(true);
    expect(lines.some((line) => line.path === '/api/auth/login')).toBe(true);
});

test('each instance reports its own process and pool figures', async () => {
    const response = await fetch(`${b.url}/metrics`, {
        headers: { Authorization: `Bearer ${PROMETHEUS_TOKEN}` }
    });
    const text = await response.text();

    expect(response.status).toBe(200);
    for (const name of [
        'pulseiq_backend_resident_memory_bytes',
        'pulseiq_db_pool_connections',
        'pulseiq_db_size_bytes'
    ]) {
        expect(text).toContain(name);
    }
});

test('stopping one instance is clean, and the other carries on', async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${a.port}/ws?token=${token}&channel=logs`);
    await new Promise((resolve, reject) => socket.once('open', resolve).once('error', reject));
    const closed = new Promise((resolve) => socket.once('close', resolve));

    a.child.kill('SIGTERM');

    expect(await closed).toBe(1001);
    expect(await a.exited).toEqual({ code: 0, signal: null });
    expect(a.output).toContain('Shutdown complete');

    const ingest = await call(b, 'POST', '/api/agent/metrics', { apiKey: host.api_key, body: sample(5) });
    expect(ingest.status).toBe(201);
    expect((await call(b, 'GET', '/api/hosts', { token })).status).toBe(200);
});

test('a killed instance leaves no lock behind', async () => {
    b.child.kill('SIGKILL');
    await b.exited;

    await waitFor(async () => {
        const { rows } = await pool.query(
            "SELECT COUNT(*)::int AS held FROM pg_locks WHERE locktype = 'advisory' AND classid = 7400"
        );
        return rows[0].held === 0;
    }, 'job locks to be released', 10000);
});
