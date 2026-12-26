const {
    app,
    pool,
    resetDb,
    createUser,
    authHeader,
    request
} = require("./helpers");

beforeEach(async () => {
    await resetDb();
});

afterAll(async () => {
    await pool.end();
});

async function createHost(user, name) {
    const response = await request(app)
        .post("/api/hosts/register")
        .set(authHeader(user.token))
        .send({ name });

    expect(response.status).toBe(201);
    return response.body.id;
}

async function createMonitor(user, name) {
    const response = await request(app)
        .post("/api/monitors")
        .set(authHeader(user.token))
        .send({ name, url: "https://example.com" });

    expect(response.status).toBe(201);
    return response.body.id;
}

async function createTrace(hostId, serviceName, route = "/api/orders") {
    await pool.query(
        `INSERT INTO traces
            (host_id, service_name, method, route, status_code, duration_ms)
         VALUES ($1, $2, 'GET', $3, 500, 1200)`,
        [hostId, serviceName, route]
    );
}

async function createAlert(hostId, serviceName, metricName = "apm_error_rate") {
    const result = await pool.query(
        `INSERT INTO alerts
            (host_id, metric_name, metric_value, average_value,
             severity, service_name, route)
         VALUES ($1, $2, 12, 2, 'warning', $3, '/api/orders')
         RETURNING id`,
        [hostId, metricName, serviceName]
    );

    return result.rows[0].id;
}

async function createAnomaly(hostId, serviceName, metricName = "apm_latency") {
    const result = await pool.query(
        `INSERT INTO anomalies
            (host_id, metric_name, value, baseline_mean,
             baseline_stddev, deviation_score, service_name, route)
         VALUES ($1, $2, 1200, 200, 50, 6, $3, '/api/orders')
         RETURNING id`,
        [hostId, metricName, serviceName]
    );

    return result.rows[0].id;
}

function getDetails(user, serviceId) {
    return request(app)
        .get(`/api/service-health/${encodeURIComponent(serviceId)}`)
        .set(authHeader(user.token));
}

test("returns monitor history and its monitor link", async () => {
    const user = await createUser();
    const monitorId = await createMonitor(user, "detail-monitor");

    const event = await pool.query(
        `INSERT INTO monitor_events
            (monitor_id, type, message, response_time_ms)
         VALUES ($1, 'DOWN', 'Connection failed', 1200)
         RETURNING id`,
        [monitorId]
    );

    const response = await getDetails(user, `monitor:${monitorId}`);

    expect(response.status).toBe(200);
    expect(response.body.service.id).toBe(`monitor:${monitorId}`);
    expect(response.body.recent_events).toHaveLength(1);
    expect(response.body.recent_events[0]).toMatchObject({
        id: event.rows[0].id,
        type: "DOWN",
        message: "Connection failed",
        response_time_ms: 1200
    });
    expect(response.body.links.monitor).toBe(`/uptime/${monitorId}`);
});

test("returns host alerts, anomalies and host link", async () => {
    const user = await createUser();
    const hostId = await createHost(user, "detail-host");

    await pool.query(
        "UPDATE hosts SET last_seen_at = NOW() WHERE id = $1",
        [hostId]
    );

    const alertId = await createAlert(hostId, null, "cpu_usage");
    const anomalyId = await createAnomaly(hostId, null, "cpu_usage");

    const response = await getDetails(user, `host:${hostId}`);

    expect(response.status).toBe(200);
    expect(response.body.service.id).toBe(`host:${hostId}`);
    expect(response.body.recent_alerts.map(item => item.id)).toContain(alertId);
    expect(response.body.anomalies.map(item => item.id)).toContain(anomalyId);
    expect(response.body.links.host).toBe(`/hosts/${hostId}`);
});

test("APM details only return alerts and anomalies for the selected host and service", async () => {
    const user = await createUser();

    const firstHost = await createHost(user, "apm-first-host");
    const secondHost = await createHost(user, "apm-second-host");

    await createTrace(firstHost, "orders-api");
    await createTrace(firstHost, "billing-api");
    await createTrace(secondHost, "orders-api");

    const matchingAlert = await createAlert(firstHost, "orders-api");
    const otherServiceAlert = await createAlert(firstHost, "billing-api");
    const otherHostAlert = await createAlert(secondHost, "orders-api");

    const matchingAnomaly = await createAnomaly(firstHost, "orders-api");
    const otherServiceAnomaly = await createAnomaly(firstHost, "billing-api");
    const otherHostAnomaly = await createAnomaly(secondHost, "orders-api");

    const serviceId = `apm:${firstHost}:orders-api`;
    const response = await getDetails(user, serviceId);

    expect(response.status).toBe(200);
    expect(response.body.service.id).toBe(serviceId);

    const alertIds = response.body.recent_alerts.map(item => item.id);
    expect(alertIds).toContain(matchingAlert);
    expect(alertIds).not.toContain(otherServiceAlert);
    expect(alertIds).not.toContain(otherHostAlert);

    const anomalyIds = response.body.anomalies.map(item => item.id);
    expect(anomalyIds).toContain(matchingAnomaly);
    expect(anomalyIds).not.toContain(otherServiceAnomaly);
    expect(anomalyIds).not.toContain(otherHostAnomaly);

    expect(response.body.links.host).toBe(`/hosts/${firstHost}`);
    expect(response.body.links.apm).toContain("/apm?");
    expect(response.body.links.apm).toContain(`host=${firstHost}`);
    expect(response.body.links.apm).toContain("service=orders-api");
});

test("does not expose another user's monitor or host details", async () => {
    const owner = await createUser();
    const otherUser = await createUser();

    const monitorId = await createMonitor(owner, "private-monitor");
    const hostId = await createHost(owner, "private-host");

    const monitorResponse = await getDetails(otherUser, `monitor:${monitorId}`);
    const hostResponse = await getDetails(otherUser, `host:${hostId}`);

    expect(monitorResponse.status).toBe(404);
    expect(hostResponse.status).toBe(404);
});

test("returns 404 for malformed or unknown service IDs", async () => {
    const user = await createUser();

    const malformed = await getDetails(user, "not-a-service");
    const unknown = await getDetails(user, "host:999999");

    expect(malformed.status).toBe(404);
    expect(unknown.status).toBe(404);
});
