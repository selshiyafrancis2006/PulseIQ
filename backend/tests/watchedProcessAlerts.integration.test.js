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
        const overflowHostId = await createRule(user, {
            ...validRule,
            host_id: 2147483648
        });
        expect(overflowHostId.status).toBe(400);

        const foreignHost = await createRule(user, {
            host_id: otherHostId,
            process_name: 'node.exe',
            metric_name: 'cpu',
            operator: '>',
            threshold: 80
        });

        expect(foreignHost.status).toBe(404);
    });

    test('rejects process rule IDs outside the PostgreSQL INTEGER range', async () => {
        const user = await createUser();

        const response = await request(app)
            .put('/api/process-rules/2147483648')
            .set(authHeader(user.token))
            .send({ threshold: 90 });

        expect(response.status).toBe(400);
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

    const watchedProcess = {
        pid: 4200,
        name: 'node.exe',
        cpu: 95,
        memory_mb: 120,
        started_at: '2026-12-03T09:00:00.000Z'
    };

    const idle = { ...watchedProcess, pid: 1, name: 'idle.exe', cpu: 1 };

    async function setup(duration = 1) {
        const user = await createUser();
        const hostId = await registerHost(user);
        const rule = await createRule(user, {
            host_id: hostId,
            process_name: 'node.exe',
            metric_name: 'cpu',
            operator: '>',
            threshold: 80,
            duration
        });

        expect(rule.status).toBe(201);
        return { user, hostId, ruleId: rule.body.id };
    }

    const processAlerts = async () => (await pool.query(
        'SELECT id, resolved_at FROM alerts WHERE process_pid IS NOT NULL ORDER BY id'
    )).rows;

    test('keeps one alert when the start time drifts', async () => {
        const { hostId } = await setup();

        for (const second of ['00', '01', '00', '01']) {
            await evaluateWatchedProcesses(hostId, [{
                ...watchedProcess,
                started_at: `2026-12-03T09:00:${second}.000Z`
            }]);
        }

        expect(await processAlerts()).toHaveLength(1);
    });

    test('resolves when a completely reported process is gone', async () => {
        const { hostId } = await setup();

        await evaluateWatchedProcesses(hostId, [watchedProcess]);
        await evaluateWatchedProcesses(hostId, [idle], { watchedNames: ['node.exe'] });

        const [alert] = await processAlerts();
        expect(alert.resolved_at).not.toBeNull();
        expect(notifyUser).toHaveBeenCalledTimes(2);
    });

    test('resolves on an exit event, but not on mere absence', async () => {
        const { hostId } = await setup();

        await evaluateWatchedProcesses(hostId, [watchedProcess]);
        await evaluateWatchedProcesses(hostId, [idle]);
        expect((await processAlerts())[0].resolved_at).toBeNull();

        await evaluateWatchedProcesses(hostId, [idle], {
            events: [{
                event_type: 'PROCESS_EXITED',
                pid: 4200,
                started_at: watchedProcess.started_at
            }]
        });
        expect((await processAlerts())[0].resolved_at).not.toBeNull();
    });

    test('recovers from a watched value outside the top list', async () => {
        const { hostId } = await setup();

        await evaluateWatchedProcesses(hostId, [watchedProcess]);
        await evaluateWatchedProcesses(hostId, [idle], {
            watched: [{ ...watchedProcess, cpu: 2 }],
            watchedNames: ['node.exe']
        });

        expect((await processAlerts())[0].resolved_at).not.toBeNull();
    });

    test('absence breaks a breach streak', async () => {
        const { hostId } = await setup(2);

        await evaluateWatchedProcesses(hostId, [watchedProcess]);
        await evaluateWatchedProcesses(hostId, [idle]);
        await evaluateWatchedProcesses(hostId, [watchedProcess]);
        expect(await processAlerts()).toHaveLength(0);

        await evaluateWatchedProcesses(hostId, [watchedProcess]);
        expect(await processAlerts()).toHaveLength(1);
    });

    test('a long gap between reports breaks a breach streak', async () => {
        const { hostId } = await setup(2);

        await evaluateWatchedProcesses(hostId, [watchedProcess], { intervalMs: 30000 });
        await pool.query(
            "UPDATE process_alert_rule_states SET updated_at = NOW() - INTERVAL '10 minutes'"
        );
        await evaluateWatchedProcesses(hostId, [watchedProcess], { intervalMs: 30000 });

        expect(await processAlerts()).toHaveLength(0);
    });

    test.each([
        ['disabling', (req, url) => req.put(url).send({ is_active: false })],
        ['editing', (req, url) => req.put(url).send({ threshold: 90 })],
        ['deleting', (req, url) => req.delete(url)]
    ])('%s a rule resolves its open alert', async (_label, change) => {
        const { user, hostId, ruleId } = await setup();

        await evaluateWatchedProcesses(hostId, [watchedProcess]);

        const url = `/api/process-rules/${ruleId}`;
        const agent = {
            put: (path) => request(app).put(path).set(authHeader(user.token)),
            delete: (path) => request(app).delete(path).set(authHeader(user.token))
        };

        expect((await change(agent, url)).status).toBe(200);
        expect((await processAlerts())[0].resolved_at).not.toBeNull();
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
