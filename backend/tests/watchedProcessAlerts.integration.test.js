jest.mock('../src/services/notification.service', () => ({
    ...jest.requireActual('../src/services/notification.service'),
    notifyUser: jest.fn().mockResolvedValue([])
}));

const {
    pool,
    resetDb,
    createUser,
    request,
    app,
    authHeader
} = require('./helpers');

const { evaluateWatchedProcesses } =
    require('../src/services/processAlerting.service');

const { notifyUser } = require('../src/services/notification.service');

async function registerHost(user, name = 'watched-process-host') {
    const response = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name });

    expect(response.status).toBe(201);
    return response.body.id;
}

const rulesRequest = (user) =>
    request(app)
        .get('/api/process-rules')
        .set(authHeader(user.token));

const createRule = (user, body) =>
    request(app)
        .post('/api/process-rules')
        .set(authHeader(user.token))
        .send(body);

beforeEach(async () => {
    await resetDb();
    notifyUser.mockClear();
});

afterAll(async () => {
    await pool.end();
});

describe('watched process alert rules', () => {
    test('creates, lists, updates and deletes a process rule', async () => {
        const user = await createUser();
        const hostId = await registerHost(user);

        const created = await createRule(user, {
            host_id: hostId,
            process_name: 'node.exe',
            metric_name: 'cpu',
            operator: '>',
            threshold: 80,
            duration: 2
        });

        expect(created.status).toBe(201);
        expect(created.body).toMatchObject({
            host_id: hostId,
            process_name: 'node.exe',
            metric_name: 'cpu',
            operator: '>',
            threshold: 80,
            duration: 2,
            is_active: true
        });

        const listed = await rulesRequest(user);
        expect(listed.status).toBe(200);
        expect(listed.body).toHaveLength(1);
        expect(listed.body[0].id).toBe(created.body.id);

        const updated = await request(app)
            .put(`/api/process-rules/${created.body.id}`)
            .set(authHeader(user.token))
            .send({ threshold: 90 });

        expect(updated.status).toBe(200);
        expect(Number(updated.body.threshold)).toBe(90);

        const deleted = await request(app)
            .delete(`/api/process-rules/${created.body.id}`)
            .set(authHeader(user.token));

        expect(deleted.status).toBe(200);
        expect((await rulesRequest(user)).body).toHaveLength(0);
    });

    test('rejects invalid rules and hosts not owned by the user', async () => {
        const user = await createUser();
        const other = await createUser();
        const otherHostId = await registerHost(other, 'another-users-host');

        const invalidMetric = await createRule(user, {
            process_name: 'node.exe',
            metric_name: 'network',
            operator: '>',
            threshold: 80
        });

        expect(invalidMetric.status).toBe(400);

        const validRule = {
            process_name: 'node.exe',
            metric_name: 'cpu',
            operator: '>',
            threshold: 80
        };

        const invalidThresholds = await Promise.all([
            createRule(user, { ...validRule, threshold: null }),
            createRule(user, { ...validRule, threshold: '' })
        ]);

        expect(invalidThresholds.map(result => result.status)).toEqual([400, 400]);

        const invalidDuration = await createRule(user, {
            ...validRule,
            duration: null
        });
        expect(invalidDuration.status).toBe(400);

        const invalidHostId = await createRule(user, {
            ...validRule,
            host_id: ''
        });
        expect(invalidHostId.status).toBe(400);

        const foreignHost = await createRule(user, {
            host_id: otherHostId,
            process_name: 'node.exe',
            metric_name: 'cpu',
            operator: '>',
            threshold: 80
        });

        expect(foreignHost.status).toBe(404);
    });

    test('rejects empty and unsupported updates and clears stale evaluation state', async () => {
        const user = await createUser();
        const hostId = await registerHost(user);

        const created = await createRule(user, {
            host_id: hostId,
            process_name: 'node.exe',
            metric_name: 'cpu',
            operator: '>',
            threshold: 80,
            duration: 2
        });

        expect(created.status).toBe(201);

        const endpoint = `/api/process-rules/${created.body.id}`;

        const emptyUpdate = await request(app)
            .put(endpoint)
            .set(authHeader(user.token))
            .send({});

        expect(emptyUpdate.status).toBe(400);

        const unsupportedUpdate = await request(app)
            .put(endpoint)
            .set(authHeader(user.token))
            .send({ is_admin: true });

        expect(unsupportedUpdate.status).toBe(400);

        await pool.query(`
            INSERT INTO process_alert_rule_states (
                host_id, rule_id, pid, started_at,
                consecutive_breaches, is_breaching, last_value
            )
            VALUES ($1, $2, 4200, $3, 1, FALSE, 85)
        `, [
            hostId,
            created.body.id,
            '2026-12-03T09:00:00.000Z'
        ]);

        const updated = await request(app)
            .put(endpoint)
            .set(authHeader(user.token))
            .send({ threshold: 90 });

        expect(updated.status).toBe(200);
        expect(Number(updated.body.threshold)).toBe(90);

        const states = await pool.query(
            'SELECT * FROM process_alert_rule_states WHERE rule_id = $1',
            [created.body.id]
        );

        expect(states.rows).toHaveLength(0);
    });
    test('triggers after the configured consecutive breaches and resolves on recovery', async () => {
        const user = await createUser();
        const hostId = await registerHost(user);

        const created = await createRule(user, {
            host_id: hostId,
            process_name: 'node.exe',
            metric_name: 'cpu',
            operator: '>=',
            threshold: 80,
            duration: 2
        });

        expect(created.status).toBe(201);

        const process = {
            pid: 4200,
            name: 'node.exe',
            cpu: 95,
            memory_mb: 120,
            started_at: '2026-12-03T09:00:00.000Z'
        };

        await evaluateWatchedProcesses(hostId, [process]);

        let alerts = await pool.query(
            `SELECT id FROM alerts
             WHERE host_id = $1 AND metric_name = 'process_cpu'`,
            [hostId]
        );
        expect(alerts.rows).toHaveLength(0);

        await evaluateWatchedProcesses(hostId, [process]);

        alerts = await pool.query(
            `SELECT id, process_name, process_pid, resolved_at
             FROM alerts
             WHERE host_id = $1 AND metric_name = 'process_cpu'`,
            [hostId]
        );

        expect(alerts.rows).toHaveLength(1);
        expect(alerts.rows[0]).toMatchObject({
            process_name: 'node.exe',
            process_pid: '4200',
            resolved_at: null
        });

        await evaluateWatchedProcesses(hostId, [{
            ...process,
            cpu: 20
        }]);

        const recovered = await pool.query(
            'SELECT resolved_at FROM alerts WHERE id = $1',
            [alerts.rows[0].id]
        );

        expect(recovered.rows[0].resolved_at).not.toBeNull();
    });

    test('does not expose another user’s process rules', async () => {
        const owner = await createUser();
        const other = await createUser();

        const created = await createRule(owner, {
            process_name: 'node.exe',
            metric_name: 'memory_mb',
            operator: '>',
            threshold: 500
        });

        expect(created.status).toBe(201);

        const response = await request(app)
            .put(`/api/process-rules/${created.body.id}`)
            .set(authHeader(other.token))
            .send({ threshold: 100 });

        expect(response.status).toBe(404);
    });
});