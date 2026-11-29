const {
    app,
    pool,
    request,
    resetDb,
    createUser,
    authHeader
} = require('./helpers');

let hostId;
let apiKey;

const countTraces = async () => {
    const result = await pool.query(
        'SELECT COUNT(*)::int AS count FROM traces WHERE host_id = $1',
        [hostId]
    );
    return result.rows[0].count;
};

const HOST_NAME = 'trace-service-host';

const rowOf = async (route) => {
    const result = await pool.query(
        `SELECT service_name, environment, service_version
         FROM traces WHERE host_id = $1 AND route = $2`,
        [hostId, route]
    );
    return result.rows[0];
};

const serviceOf = async (route) => (await rowOf(route)).service_name;

beforeAll(async () => {
    await resetDb();

    const user = await createUser();

    const registration = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name: HOST_NAME });

    expect(registration.status).toBe(201);

    hostId = registration.body.id;
    apiKey = registration.body.api_key;
});

afterAll(async () => {
    await pool.end();
});

test('batch ingestion stores the service name trimmed, and defaults to the host name when missing or blank', async () => {
    const response = await request(app)
        .post('/api/agent/traces/batch')
        .set('x-api-key', apiKey)
        .send({
            traces: [
                { method: 'GET', route: '/svc/named', service_name: '  checkout-api  ' },
                { method: 'GET', route: '/svc/missing' },
                { method: 'GET', route: '/svc/blank', service_name: '   ' },
                { method: 'GET', route: '/svc/null', service_name: null }
            ]
        });

    expect(response.status).toBe(201);
    expect(response.body.accepted).toBe(4);

    expect(await serviceOf('/svc/named')).toBe('checkout-api');
    expect(await serviceOf('/svc/missing')).toBe(HOST_NAME);
    expect(await serviceOf('/svc/blank')).toBe(HOST_NAME);
    expect(await serviceOf('/svc/null')).toBe(HOST_NAME);
});

test('batch ingestion stores environment and version, and still accepts the legacy "service" key', async () => {
    const response = await request(app)
        .post('/api/agent/traces/batch')
        .set('x-api-key', apiKey)
        .send({
            traces: [
                {
                    method: 'GET',
                    route: '/svc/tagged',
                    service_name: 'orders',
                    environment: ' production ',
                    service_version: '1.4.2'
                },
                { method: 'GET', route: '/svc/legacy', service: 'legacy-api' },
                { method: 'GET', route: '/svc/untagged' }
            ]
        });

    expect(response.status).toBe(201);
    expect(response.body.accepted).toBe(3);

    expect(await rowOf('/svc/tagged')).toEqual({
        service_name: 'orders',
        environment: 'production',
        service_version: '1.4.2'
    });
    expect(await serviceOf('/svc/legacy')).toBe('legacy-api');
    expect(await rowOf('/svc/untagged')).toEqual({
        service_name: HOST_NAME,
        environment: null,
        service_version: null
    });
});

test('rows inserted without a service name get the host name from the database', async () => {
    await pool.query(
        `INSERT INTO traces (host_id, method, route, status_code, duration_ms)
         VALUES ($1, 'GET', '/svc/direct', 200, 5)`,
        [hostId]
    );

    expect(await serviceOf('/svc/direct')).toBe(HOST_NAME);
});

test('batch ingestion keeps different services from one host apart', async () => {
    const response = await request(app)
        .post('/api/agent/traces/batch')
        .set('x-api-key', apiKey)
        .send({
            traces: [
                { method: 'GET', route: '/svc/split', service_name: 'orders' },
                { method: 'GET', route: '/svc/split', service_name: 'billing' },
                { method: 'GET', route: '/svc/split', service_name: 'billing' }
            ]
        });

    expect(response.status).toBe(201);

    const result = await pool.query(
        `SELECT service_name, COUNT(*)::int AS count
         FROM traces
         WHERE host_id = $1 AND route = '/svc/split'
         GROUP BY service_name
         ORDER BY service_name`,
        [hostId]
    );

    expect(result.rows).toEqual([
        { service_name: 'billing', count: 2 },
        { service_name: 'orders', count: 1 }
    ]);
});

test('a 100 character service name is accepted', async () => {
    const name = 'a'.repeat(100);

    const response = await request(app)
        .post('/api/agent/traces/batch')
        .set('x-api-key', apiKey)
        .send({ traces: [{ method: 'GET', route: '/svc/max', service_name: name }] });

    expect(response.status).toBe(201);
    expect(await serviceOf('/svc/max')).toBe(name);
});

test('single trace endpoint stores the service name', async () => {
    const response = await request(app)
        .post('/api/agent/traces')
        .set('x-api-key', apiKey)
        .send({
            method: 'GET',
            route: '/svc/single',
            status_code: 200,
            duration_ms: 4,
            service_name: 'billing',
            environment: 'staging',
            service_version: '2.0.0'
        });

    expect(response.status).toBe(201);
    expect(response.body.service_name).toBe('billing');
    expect(response.body.environment).toBe('staging');
    expect(response.body.service_version).toBe('2.0.0');
    expect(await serviceOf('/svc/single')).toBe('billing');
});

test('single trace endpoint defaults the service name to the host name', async () => {
    const response = await request(app)
        .post('/api/agent/traces')
        .set('x-api-key', apiKey)
        .send({ method: 'GET', route: '/svc/single-none', duration_ms: 4 });

    expect(response.status).toBe(201);
    expect(response.body.service_name).toBe(HOST_NAME);
    expect(response.body.environment).toBeNull();
});

test.each([
    ['a number', 123],
    ['an object', { name: 'x' }],
    ['a name over 100 characters', 'x'.repeat(101)],
    ['a name with control characters', 'bad\u0007name']
])('batch ingestion rejects only an invalid service_name: %s', async (_description, service) => {
    const before = await countTraces();

    const response = await request(app)
        .post('/api/agent/traces/batch')
        .set('x-api-key', apiKey)
        .send({
            traces: [
                { method: 'GET', route: '/svc/good', service_name: 'ok' },
                { method: 'GET', route: '/svc/bad', service_name: service }
            ]
        });

    expect(response.status).toBe(201);
    expect(response.body.accepted).toBe(1);
    expect(response.body.rejected).toBe(1);
    expect(response.body.errors).toEqual([
        { index: 1, error: 'Invalid service_name' }
    ]);
    expect(await countTraces()).toBe(before + 1);
    expect(await serviceOf('/svc/good')).toBe('ok');
});

test.each([
    ['a number', 123],
    ['a name over 100 characters', 'x'.repeat(101)],
    ['a name with control characters', 'bad\u0007name']
])('single trace endpoint rejects %s as service_name', async (_description, service) => {
    const before = await countTraces();

    const response = await request(app)
        .post('/api/agent/traces')
        .set('x-api-key', apiKey)
        .send({ method: 'GET', route: '/svc/single-bad', service_name: service });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe('Invalid service_name');
    expect(await countTraces()).toBe(before);
});

test.each([
    ['environment', 'e'.repeat(51), 'Invalid environment'],
    ['environment', 'bad\u0007env', 'Invalid environment'],
    ['service_version', 'v'.repeat(51), 'Invalid service_version'],
    ['service_version', 42, 'Invalid service_version']
])('batch ingestion rejects an invalid %s (%#)', async (field, value, message) => {
    const before = await countTraces();

    const response = await request(app)
        .post('/api/agent/traces/batch')
        .set('x-api-key', apiKey)
        .send({
            traces: [
                { method: 'GET', route: '/svc/label-good' },
                { method: 'GET', route: '/svc/label-bad', [field]: value }
            ]
        });

    expect(response.status).toBe(201);
    expect(response.body.accepted).toBe(1);
    expect(response.body.errors).toEqual([{ index: 1, error: message }]);
    expect(await countTraces()).toBe(before + 1);
});
