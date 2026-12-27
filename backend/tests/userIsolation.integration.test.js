// One account must not read, change or delete another account's records.
// Isolation is enforced by the queries, so each resource is tried by id.
// Add a case here with every new route that takes an id.
const { app, pool, request, resetDb, createUser, authHeader } = require('./helpers');

let owner;
let stranger;
const ids = {};

const call = (user, method, url, body) =>
    request(app)[method](url).set(authHeader(user.token)).send(body);

async function create(url, body) {
    const res = await call(owner, 'post', url, body);

    if (res.status >= 300) {
        throw new Error(`${url}: ${res.status} ${JSON.stringify(res.body)}`);
    }

    return res.body.id ?? res.body.dashboard?.id ?? res.body.test?.id ??
        res.body.group?.id ?? res.body.host?.id;
}

beforeAll(async () => {
    await resetDb();
    owner = await createUser();
    stranger = await createUser();

    ids.host = await create('/api/hosts/register', { name: 'private-host' });
    ids.monitor = await create('/api/monitors', { name: 'private-monitor', url: 'https://example.com' });
    await pool.query(
        "INSERT INTO monitor_results (monitor_id, status) VALUES ($1, 'UP')",
        [ids.monitor]
    );
    await pool.query(
        "INSERT INTO monitor_events (monitor_id, type, message) VALUES ($1, 'DOWN', 'private-event')",
        [ids.monitor]
    );
    ids.dashboard = await create('/api/dashboards', { name: 'private-dashboard' });
    ids.group = await create('/api/service-health/groups', {
        name: 'private-group',
        members: [{ type: 'host', host_id: ids.host }]
    });
    ids.apiTest = await create('/api/api-tests', {
        name: 'private-test',
        steps: [{ name: 'one', method: 'GET', url: 'https://example.com' }]
    });
    ids.rule = (await pool.query(
        'SELECT id FROM alert_rules WHERE user_id = $1 LIMIT 1',
        [owner.id]
    )).rows[0].id;
});

afterAll(() => pool.end());

const cases = () => [
    ['get', `/api/hosts/${ids.host}`],
    ['get', `/api/hosts/${ids.host}/processes`],
    ['get', `/api/hosts/${ids.host}/processes/history?name=node`],
    ['patch', `/api/hosts/${ids.host}`, { name: 'taken' }],
    ['post', `/api/hosts/${ids.host}/regenerate-key`],
    ['delete', `/api/hosts/${ids.host}`],
    ['get', `/api/monitors/${ids.monitor}`],
    ['get', `/api/monitors/${ids.monitor}/history`],
    ['get', `/api/monitors/${ids.monitor}/uptime`],
    ['get', `/api/monitors/${ids.monitor}/events`],
    ['get', `/api/monitors/${ids.monitor}/locations`],
    ['get', `/api/monitors/${ids.monitor}/escalation`],
    ['get', `/api/monitors/${ids.monitor}/notification-channels`],
    ['patch', `/api/monitors/${ids.monitor}`, { name: 'taken' }],
    ['patch', `/api/monitors/${ids.monitor}/pause`],
    ['delete', `/api/monitors/${ids.monitor}`],
    ['get', `/api/dashboards/${ids.dashboard}`],
    ['patch', `/api/dashboards/${ids.dashboard}`, { name: 'taken' }],
    ['delete', `/api/dashboards/${ids.dashboard}`],
    ['get', `/api/service-health/groups/${ids.group}`],
    ['delete', `/api/service-health/groups/${ids.group}`],
    ['get', `/api/api-tests/${ids.apiTest}`],
    ['get', `/api/api-tests/${ids.apiTest}/runs`],
    ['patch', `/api/api-tests/${ids.apiTest}`, { name: 'taken' }],
    ['delete', `/api/api-tests/${ids.apiTest}`],
    ['delete', `/api/alert-rules/${ids.rule}`]
];

test('another account is refused and nothing changes', async () => {
    const snapshot = async () => (await pool.query(
        `SELECT
            (SELECT row_to_json(h) FROM (SELECT name, api_key_hash FROM hosts WHERE id = $1) h) AS host,
            (SELECT row_to_json(m) FROM (SELECT name, is_active FROM monitors WHERE id = $2) m) AS monitor,
            (SELECT name FROM dashboards WHERE id = $3) AS dashboard,
            (SELECT name FROM service_groups WHERE id = $4) AS service_group,
            (SELECT name FROM api_tests WHERE id = $5) AS api_test,
            (SELECT COUNT(*)::int FROM alert_rules WHERE id = $6) AS rule`,
        [ids.host, ids.monitor, ids.dashboard, ids.group, ids.apiTest, ids.rule]
    )).rows[0];

    const before = await snapshot();
    const leaked = [];

    for (const [method, url, body] of cases()) {
        const res = await call(stranger, method, url, body);
        // A list filtered down to nothing reveals nothing either.
        const empty = method === 'get' && res.status === 200 &&
            Array.isArray(res.body) && res.body.length === 0;
        if (!empty && ![403, 404].includes(res.status)) {
            leaked.push(`${method} ${url} -> ${res.status}`);
        }
    }

    expect(leaked).toEqual([]);
    expect(await snapshot()).toEqual(before);
});

test.each(['/api/hosts', '/api/monitors', '/api/dashboards', '/api/api-tests', '/api/alert-rules'])(
    '%s lists nothing of another account',
    async (url) => {
        const res = await call(stranger, 'get', url);

        expect(res.status).toBe(200);
        expect(JSON.stringify(res.body)).not.toContain('private-');
    }
);
