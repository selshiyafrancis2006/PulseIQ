const {
    pool,
    resetDb,
    createUser,
    request,
    app,
    authHeader
} = require('./helpers');

async function createHost(user) {
    const response = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name: `anomalies-api-${Date.now()}-${Math.random()}` });

    expect(response.status).toBe(201);

    return response.body.id;
}

afterAll(async () => {
    await pool.end();
});

beforeEach(async () => {
    await resetDb();
});

describe('GET /api/anomalies', () => {
    test('requires authentication', async () => {
        const response = await request(app).get('/api/anomalies?host_id=1');

        expect(response.status).toBe(401);
    });

    test('returns 400 when host_id is missing', async () => {
        const user = await createUser();

        const response = await request(app)
            .get('/api/anomalies')
            .set(authHeader(user.token));

        expect(response.status).toBe(400);
        expect(response.body.error).toBe('host_id is required');
    });

    test.each([
        ['abc'],
        ['1.5'],
        ['-1'],
        ['0'],
        ['1e3'],
        ['01'],
        [' 1'],
        ['1 OR 1=1'],
        ['99999999999'],
        ['9007199254740993']
    ])('returns 400 for host_id %p', async (hostId) => {
        const user = await createUser();

        const response = await request(app)
            .get('/api/anomalies')
            .query({ host_id: hostId })
            .set(authHeader(user.token));

        expect(response.status).toBe(400);
        expect(response.body.error).toBe('host_id must be a positive integer');
    });

    test('returns 400 when host_id is repeated', async () => {
        const user = await createUser();

        const response = await request(app)
            .get('/api/anomalies?host_id=1&host_id=2')
            .set(authHeader(user.token));

        expect(response.status).toBe(400);
    });

    test('returns 404 for a host that does not exist', async () => {
        const user = await createUser();

        const response = await request(app)
            .get('/api/anomalies?host_id=2147483647')
            .set(authHeader(user.token));

        expect(response.status).toBe(404);
    });

    test("returns 404 for another user's host", async () => {
        const owner = await createUser();
        const other = await createUser();
        const hostId = await createHost(owner);

        const response = await request(app)
            .get(`/api/anomalies?host_id=${hostId}`)
            .set(authHeader(other.token));

        expect(response.status).toBe(404);
    });

    test("returns the owner's anomalies, newest first", async () => {
        const user = await createUser();
        const hostId = await createHost(user);

        await pool.query(
            `INSERT INTO anomalies
                (host_id, metric_name, value, baseline_mean, baseline_stddev, deviation_score, bucket_start, timestamp)
             VALUES
                ($1, 'cpu_usage', 90, 30, 5, 12, '2026-11-23T08:00:00Z', '2026-11-23T08:00:00Z'),
                ($1, 'memory_usage', 95, 50, 5, 9, '2026-11-23T09:00:00Z', '2026-11-23T09:00:00Z')`,
            [hostId]
        );

        const response = await request(app)
            .get(`/api/anomalies?host_id=${hostId}`)
            .set(authHeader(user.token));

        expect(response.status).toBe(200);
        expect(response.body.map((row) => row.metric_name)).toEqual([
            'memory_usage',
            'cpu_usage'
        ]);
    });
});

describe('PATCH /api/anomalies/:id/status', () => {
    async function createAnomaly(hostId) {
        const result = await pool.query(
            `INSERT INTO anomalies
                (host_id, metric_name, value, baseline_mean, baseline_stddev,
                 deviation_score, bucket_start, timestamp)
             VALUES ($1, 'cpu_usage', 90, 30, 5, 12, NOW(), NOW())
             RETURNING id`,
            [hostId]
        );

        return result.rows[0].id;
    }

    test('requires authentication', async () => {
        const response = await request(app)
            .patch('/api/anomalies/1/status')
            .send({ status: 'acknowledged' });

        expect(response.status).toBe(401);
    });

    test('rejects invalid status values', async () => {
        const user = await createUser();

        const response = await request(app)
            .patch('/api/anomalies/1/status')
            .set(authHeader(user.token))
            .send({ status: 'deleted' });

        expect(response.status).toBe(400);
    });

    test('updates status for an anomaly owned by the user', async () => {
        const user = await createUser();
        const hostId = await createHost(user);
        const anomalyId = await createAnomaly(hostId);

        const response = await request(app)
            .patch(`/api/anomalies/${anomalyId}/status`)
            .set(authHeader(user.token))
            .send({ status: 'acknowledged' });

        expect(response.status).toBe(200);
        expect(response.body.status).toBe('acknowledged');
        expect(response.body.status_updated_by).toBe(user.id);
    });

    test('does not update another user anomaly', async () => {
        const owner = await createUser();
        const other = await createUser();
        const hostId = await createHost(owner);
        const anomalyId = await createAnomaly(hostId);

        const response = await request(app)
            .patch(`/api/anomalies/${anomalyId}/status`)
            .set(authHeader(other.token))
            .send({ status: 'expected' });

        expect(response.status).toBe(404);
    });
});

describe('POST /api/anomalies/mute', () => {
    test('requires authentication', async () => {
        const response = await request(app)
            .post('/api/anomalies/mute')
            .send({
                host_id: 1,
                metric_name: 'cpu_usage',
                duration_minutes: 60
            });

        expect(response.status).toBe(401);
    });

    test('rejects invalid mute duration', async () => {
        const user = await createUser();
        const hostId = await createHost(user);

        const response = await request(app)
            .post('/api/anomalies/mute')
            .set(authHeader(user.token))
            .send({
                host_id: hostId,
                metric_name: 'cpu_usage',
                duration_minutes: 0
            });

        expect(response.status).toBe(400);
    });

    test('creates a mute for an owned host and metric series', async () => {
        const user = await createUser();
        const hostId = await createHost(user);

        const response = await request(app)
            .post('/api/anomalies/mute')
            .set(authHeader(user.token))
            .send({
                host_id: hostId,
                metric_name: 'cpu_usage',
                service_name: '',
                route: '',
                duration_minutes: 60
            });

        expect(response.status).toBe(201);
        expect(response.body.host_id).toBe(hostId);
        expect(response.body.metric_name).toBe('cpu_usage');

        const stored = await pool.query(
            `SELECT user_id, muted_until
             FROM anomaly_mutes
             WHERE host_id = $1 AND metric_name = 'cpu_usage'
               AND service_name = '' AND route = ''`,
            [hostId]
        );

        expect(stored.rows).toHaveLength(1);
        expect(stored.rows[0].user_id).toBe(user.id);
        expect(new Date(stored.rows[0].muted_until).getTime()).toBeGreaterThan(Date.now());
    });

    test('does not create a mute for another user host', async () => {
        const owner = await createUser();
        const other = await createUser();
        const hostId = await createHost(owner);

        const response = await request(app)
            .post('/api/anomalies/mute')
            .set(authHeader(other.token))
            .send({
                host_id: hostId,
                metric_name: 'cpu_usage',
                duration_minutes: 60
            });

        expect(response.status).toBe(404);
    });
});

// Step 6: anomaly filtering, pagination, and mute lifecycle.
describe('GET /api/anomalies filters and pagination', () => {
    test('filters by metric and severity while preserving array response', async () => {
        const user = await createUser();
        const hostId = await createHost(user);

        await pool.query(
            `INSERT INTO anomalies
                (host_id, metric_name, value, baseline_mean, baseline_stddev,
                 deviation_score, severity, bucket_start, timestamp)
             VALUES
                ($1, 'cpu_usage', 90, 30, 5, 12, 'critical', NOW(), NOW()),
                ($1, 'memory_usage', 85, 40, 5, 9, 'warning', NOW(), NOW())`,
            [hostId]
        );

        const response = await request(app)
            .get(`/api/anomalies?host_id=${hostId}&metric_name=cpu_usage&severity=critical`)
            .set(authHeader(user.token));

        expect(response.status).toBe(200);
        expect(Array.isArray(response.body)).toBe(true);
        expect(response.body).toHaveLength(1);
        expect(response.body[0].metric_name).toBe('cpu_usage');
        expect(response.body[0].severity).toBe('critical');
    });

    test('supports limit and offset', async () => {
        const user = await createUser();
        const hostId = await createHost(user);

        await pool.query(
            `INSERT INTO anomalies
                (host_id, metric_name, value, baseline_mean, baseline_stddev,
                 deviation_score, bucket_start, timestamp)
             SELECT $1, 'cpu_usage', 90, 30, 5, 12,
                    NOW() - (n * INTERVAL '1 minute'),
                    NOW() - (n * INTERVAL '1 minute')
             FROM generate_series(1, 3) AS n`,
            [hostId]
        );

        const response = await request(app)
            .get(`/api/anomalies?host_id=${hostId}&limit=1&offset=1`)
            .set(authHeader(user.token));

        expect(response.status).toBe(200);
        expect(response.body).toHaveLength(1);
    });

    test.each([
        ['metric_name', 'unknown_metric'],
        ['severity', 'urgent'],
        ['status', 'closed'],
        ['limit', '0'],
        ['offset', '-1'],
        ['from', 'not-a-date']
    ])('rejects invalid %s filter', async (key, value) => {
        const user = await createUser();
        const hostId = await createHost(user);

        const response = await request(app)
            .get(`/api/anomalies?host_id=${hostId}&${key}=${encodeURIComponent(value)}`)
            .set(authHeader(user.token));

        expect(response.status).toBe(400);
    });
});

describe('Anomaly mute lifecycle', () => {
    test.each([
        [255, 201],
        [256, 400]
    ])('answers a %i character route with %i', async (length, status) => {
        const user = await createUser();
        const hostId = await createHost(user);

        const response = await request(app)
            .post('/api/anomalies/mute')
            .set(authHeader(user.token))
            .send({
                host_id: hostId,
                metric_name: 'apm_p95_ms',
                route: `/${'a'.repeat(length - 1)}`,
                duration_minutes: 60
            });

        expect(response.status).toBe(status);
    });

    test('rejects an unknown anomaly metric when creating a mute', async () => {
        const user = await createUser();
        const hostId = await createHost(user);

        const response = await request(app)
            .post('/api/anomalies/mute')
            .set(authHeader(user.token))
            .send({
                host_id: hostId,
                metric_name: 'made_up_metric',
                duration_minutes: 60
            });

        expect(response.status).toBe(400);
    });

    test('lists active mutes for the owned host', async () => {
        const user = await createUser();
        const hostId = await createHost(user);

        const created = await request(app)
            .post('/api/anomalies/mute')
            .set(authHeader(user.token))
            .send({
                host_id: hostId,
                metric_name: 'cpu_usage',
                duration_minutes: 60
            });

        expect(created.status).toBe(201);

        const response = await request(app)
            .get(`/api/anomalies/mutes?host_id=${hostId}`)
            .set(authHeader(user.token));

        expect(response.status).toBe(200);
        expect(response.body).toHaveLength(1);
        expect(response.body[0].metric_name).toBe('cpu_usage');
        expect(response.body[0].id).toBeDefined();
    });

    test('cancels an owned mute', async () => {
        const user = await createUser();
        const hostId = await createHost(user);

        const created = await request(app)
            .post('/api/anomalies/mute')
            .set(authHeader(user.token))
            .send({
                host_id: hostId,
                metric_name: 'cpu_usage',
                duration_minutes: 60
            });

        const muteId = created.body.id;

        const cancelled = await request(app)
            .delete(`/api/anomalies/mutes/${muteId}`)
            .set(authHeader(user.token));

        expect(cancelled.status).toBe(200);
        expect(cancelled.body.id).toBe(muteId);

        const stored = await pool.query(
            'SELECT id FROM anomaly_mutes WHERE id = $1',
            [muteId]
        );
        expect(stored.rows).toHaveLength(0);
    });

    test('does not allow another user to cancel a mute', async () => {
        const owner = await createUser();
        const other = await createUser();
        const hostId = await createHost(owner);

        const created = await request(app)
            .post('/api/anomalies/mute')
            .set(authHeader(owner.token))
            .send({
                host_id: hostId,
                metric_name: 'cpu_usage',
                duration_minutes: 60
            });

        const response = await request(app)
            .delete(`/api/anomalies/mutes/${created.body.id}`)
            .set(authHeader(other.token));

        expect(response.status).toBe(404);

        const stored = await pool.query(
            'SELECT id FROM anomaly_mutes WHERE id = $1',
            [created.body.id]
        );
        expect(stored.rows).toHaveLength(1);
    });
});
