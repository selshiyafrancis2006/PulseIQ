// What the statuses `expected` and `not_anomaly` change, against the real
// test database. Mocked tests cannot show this: the tolerance is read by the
// same SQL that finds the candidates.

const {
    pool,
    resetDb,
    createUser,
    request,
    app,
    authHeader
} = require('./helpers');

const {
    recomputeBaselines,
    detectHourlyAnomalies,
    detectFastAnomalies
} = require('../src/services/baseline.service');

const { detectApmAnomalies } = require('../src/services/apmAlerting.service');

const MINUTE = 60 * 1000;
const ROUTE = '/api/orders';

let user;
let hostId;

beforeEach(async () => {
    await resetDb();

    user = await createUser();

    const response = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name: `feedback-${Math.random().toString(36).slice(2, 8)}` });

    expect(response.status).toBe(201);
    hostId = response.body.id;
});

afterAll(async () => {
    await pool.end();
});

// Sets a status through the real endpoint, as the Anomalies page does.
async function setStatus(anomalyId, status) {
    const response = await request(app)
        .patch(`/api/anomalies/${anomalyId}/status`)
        .set(authHeader(user.token))
        .send({ status });

    expect(response.status).toBe(200);
}

async function anomalyRows(metric) {
    const result = await pool.query(
        `SELECT id, metric_name, value, severity, status, notified_at,
                notification_claimed_at, bucket_start, ended_at
         FROM anomalies
         WHERE host_id = $1 AND ($2::text IS NULL OR metric_name = $2)
         ORDER BY id`,
        [hostId, metric || null]
    );

    return result.rows;
}

describe('host metrics', () => {
    async function insertBucket(hoursAgo, cpu) {
        await pool.query(
            `INSERT INTO metric_rollups_1h
                (host_id, bucket_start, cpu_usage_avg, cpu_usage_min,
                 cpu_usage_max, sample_count)
             VALUES
                ($1, date_trunc('hour', NOW()) - make_interval(hours => $2::int),
                 $3, $3, $3, 720)`,
            [hostId, hoursAgo, cpu]
        );
    }

    async function seedNormal(firstHoursAgo, count = 48) {
        for (let i = 0; i < count; i += 1) {
            await insertBucket(firstHoursAgo + i, 30 + Math.sin(i) * 2);
        }
    }

    async function detect() {
        const client = await pool.connect();

        try {
            await client.query('BEGIN');
            const summary = await detectHourlyAnomalies(client);
            await client.query('COMMIT');
            return summary;
        } finally {
            client.release();
        }
    }

    // 48 normal hours, then one hour at 90 that becomes an incident.
    async function firstIncident() {
        await seedNormal(10, 48);
        await recomputeBaselines();
        await insertBucket(9, 90);
        await detect();

        const rows = await anomalyRows('cpu_usage');
        expect(rows).toHaveLength(1);

        return rows[0];
    }

    test('records the actual team member as the status updater', async () => {
        const incident = await firstIncident();

        const added = await request(app)
            .post('/api/account/team')
            .set(authHeader(user.token))
            .send({
                email: 'anomaly-editor@test.dev',
                role: 'editor',
                password: 'member-pass-1',
                current_password: 'password123'
            });

        expect(added.status).toBe(201);

        const login = await request(app)
            .post('/api/auth/login')
            .send({
                email: 'anomaly-editor@test.dev',
                password: 'member-pass-1'
            });

        expect(login.status).toBe(200);

        const editorResult = await pool.query(
            'SELECT id FROM users WHERE email = $1',
            ['anomaly-editor@test.dev']
        );
        const editorId = editorResult.rows[0].id;

        const response = await request(app)
            .patch(`/api/anomalies/${incident.id}/status`)
            .set(authHeader(login.body.token))
            .send({ status: 'expected' });

        expect(response.status).toBe(200);
        expect(Number(response.body.status_updated_by)).toBe(Number(editorId));
        expect(Number(response.body.status_updated_by)).not.toBe(Number(user.id));

        const stored = await pool.query(
            'SELECT status_updated_by FROM anomalies WHERE id = $1',
            [incident.id]
        );

        expect(Number(stored.rows[0].status_updated_by)).toBe(Number(editorId));
    });
    test.each(['expected', 'not_anomaly'])(
        'a later spike no worse than one marked %s is held back',
        async (status) => {
            const incident = await firstIncident();
            await setStatus(incident.id, status);

            // Far from the incident, so it cannot extend it; same size.
            await insertBucket(1, 88);
            const summary = await detect();

            expect(summary.detected).toBe(0);
            expect(summary.guarded).toBe(1);
            expect(await anomalyRows('cpu_usage')).toHaveLength(1);
        }
    );

    test('without feedback the same later spike is reported', async () => {
        await firstIncident();

        await insertBucket(1, 88);
        const summary = await detect();

        expect(summary.detected).toBe(1);
        expect(await anomalyRows('cpu_usage')).toHaveLength(2);
    });

    test('acknowledged does not hold anything back', async () => {
        const incident = await firstIncident();
        await setStatus(incident.id, 'acknowledged');

        await insertBucket(1, 88);

        expect((await detect()).detected).toBe(1);
    });

    test('feedback on another metric or host does not apply', async () => {
        const incident = await firstIncident();
        await setStatus(incident.id, 'expected');

        await pool.query(
            `UPDATE anomalies SET metric_name = 'memory_usage' WHERE id = $1`,
            [incident.id]
        );

        await insertBucket(1, 88);

        expect((await detect()).detected).toBe(1);
    });

    test('feedback older than the lookback no longer applies', async () => {
        const incident = await firstIncident();
        await setStatus(incident.id, 'expected');

        await pool.query(
            `UPDATE anomalies
             SET status_updated_at = NOW() - INTERVAL '15 days'
             WHERE id = $1`,
            [incident.id]
        );

        await insertBucket(1, 88);

        expect((await detect()).detected).toBe(1);
    });

    test('changing the status back to open removes the feedback', async () => {
        const incident = await firstIncident();
        await setStatus(incident.id, 'expected');
        await setStatus(incident.id, 'open');

        await insertBucket(1, 88);

        expect((await detect()).detected).toBe(1);
    });

    test('a clearly worse spike is reported even after feedback', async () => {
        const incident = await firstIncident();
        await setStatus(incident.id, 'expected');

        // 90 was marked. 120 deviates far more than 1.25 x that.
        await insertBucket(1, 120);
        const summary = await detect();

        expect(summary.detected).toBe(1);
    });

    test('an expected incident that gets worse is reopened and sent again', async () => {
        const incident = await firstIncident();
        await setStatus(incident.id, 'expected');
        await pool.query(
            `UPDATE anomalies SET notified_at = NOW() WHERE id = $1`,
            [incident.id]
        );

        // The next hour after the incident, much higher: extends it.
        await insertBucket(8, 130);
        const summary = await detect();

        expect(summary.extended).toBe(1);

        const [row] = await anomalyRows('cpu_usage');

        expect(row.status).toBe('open');
        expect(row.notified_at).toBeNull();
        expect(row.notification_claimed_at).toBeNull();
    });

    test('an acknowledged incident that gets worse stays acknowledged', async () => {
        const incident = await firstIncident();
        await setStatus(incident.id, 'acknowledged');

        await insertBucket(8, 130);
        await detect();

        const [row] = await anomalyRows('cpu_usage');

        expect(row.status).toBe('acknowledged');
    });

    test('a spike held back by feedback does not extend the incident', async () => {
        const incident = await firstIncident();
        await setStatus(incident.id, 'expected');
        const before = incident.ended_at;

        await insertBucket(8, 88);
        await detect();

        const [row] = await anomalyRows('cpu_usage');

        expect(new Date(row.ended_at).getTime()).toBe(new Date(before).getTime());
        expect(row.status).toBe('expected');
    });

    test('the fast path holds back a deviation covered by feedback', async () => {
        await seedNormal(10, 48);
        await recomputeBaselines();

        // A marked incident far in the past is enough to carry the tolerance.
        await pool.query(
            `INSERT INTO anomalies
                (host_id, metric_name, value, baseline_mean, baseline_stddev,
                 deviation_score, bucket_start, ended_at, severity, source,
                 status, status_updated_at, notified_at)
             VALUES
                ($1, 'cpu_usage', 90, 30, 2, 30,
                 NOW() - INTERVAL '5 days',
                 NOW() - INTERVAL '5 days' + INTERVAL '1 hour',
                 'critical', 'hourly', 'expected', NOW(), NOW())`,
            [hostId]
        );

        const now = new Date();
        const windowEnd = Math.floor(now.getTime() / (5 * MINUTE)) * 5 * MINUTE;

        for (let i = 1; i <= 3; i += 1) {
            await pool.query(
                `INSERT INTO metric_rollups_5m
                    (host_id, bucket_start, cpu_usage_avg, cpu_usage_min,
                     cpu_usage_max, sample_count)
                 VALUES ($1, $2, 88, 88, 88, 30)`,
                [hostId, new Date(windowEnd - i * 5 * MINUTE)]
            );
        }

        const client = await pool.connect();
        let summary;

        try {
            await client.query('BEGIN');
            summary = await detectFastAnomalies(client, now);
            await client.query('COMMIT');
        } finally {
            client.release();
        }

        expect(summary.detected).toBe(0);
        expect(summary.guarded).toBe(1);
    });

    test('hours of a not_anomaly incident go back into the baseline; expected ones do not', async () => {
        const incident = await firstIncident();

        const baselineSamples = async () => {
            await recomputeBaselines();

            const result = await pool.query(
                `SELECT sample_count FROM metric_baselines
                 WHERE host_id = $1 AND metric_name = 'cpu_usage'
                   AND season_type = 'overall'`,
                [hostId]
            );

            return Number(result.rows[0].sample_count);
        };

        const withIncidentLeftOut = await baselineSamples();

        await setStatus(incident.id, 'expected');
        expect(await baselineSamples()).toBe(withIncidentLeftOut);

        await setStatus(incident.id, 'not_anomaly');
        expect(await baselineSamples()).toBe(withIncidentLeftOut + 1);

        await setStatus(incident.id, 'open');
        expect(await baselineSamples()).toBe(withIncidentLeftOut);
    });
});

describe('APM routes', () => {
    async function addBaseline(metric, median, spread) {
        await pool.query(
            `INSERT INTO apm_route_metric_baselines
                (host_id, service_name, route, metric_name, season_type,
                 season_key, median_value, mad, robust_stddev, sample_count)
             VALUES ($1, 'shop', $2, $3, 'overall', 0, $4, 0, $5, 168)`,
            [hostId, ROUTE, metric, median, spread]
        );
    }

    // `perWindow` requests in each 5-minute window, window 0 being the
    // current one, with the given duration.
    async function addTraffic(now, windows, perWindow, duration = 100) {
        for (const index of windows) {
            const at = new Date(now.getTime() - (index * 5 + 2) * MINUTE);

            await pool.query(
                `INSERT INTO traces
                    (host_id, method, route, service_name, status_code,
                     duration_ms, timestamp)
                 SELECT $1, 'GET', $2, 'shop', 200, $3::int, $4::timestamptz
                 FROM generate_series(1, $5::int)`,
                [hostId, ROUTE, duration, at, perWindow]
            );
        }
    }

    const later = (now, minutes) => new Date(now.getTime() + minutes * MINUTE);

    test('a latency spike no worse than one marked expected is held back', async () => {
        const first = new Date();
        await addBaseline('apm_p95_ms', 100, 10);
        await addTraffic(first, [0], 30, 2000);

        expect(await detectApmAnomalies(first)).toBe(1);

        const [incident] = await anomalyRows('apm_p95_ms');
        await setStatus(incident.id, 'expected');

        // Latency stays at the marked level: the incident ends, nothing opens.
        expect(await detectApmAnomalies(later(first, 1))).toBe(0);

        let rows = await anomalyRows('apm_p95_ms');
        expect(rows).toHaveLength(1);
        expect(rows[0].ended_at).not.toBeNull();
        expect(rows[0].status).toBe('expected');

        // It comes back at the same level some time later: still quiet.
        const again = later(first, 60);
        await addTraffic(again, [0], 30, 2000);

        expect(await detectApmAnomalies(again)).toBe(0);
        expect(await anomalyRows('apm_p95_ms')).toHaveLength(1);
    });

    test('a latency spike far worse than the marked one is reported', async () => {
        const first = new Date();
        await addBaseline('apm_p95_ms', 100, 10);
        await addTraffic(first, [0], 30, 2000);
        await detectApmAnomalies(first);

        const [incident] = await anomalyRows('apm_p95_ms');
        await setStatus(incident.id, 'expected');
        await detectApmAnomalies(later(first, 1));

        const again = later(first, 60);
        await addTraffic(again, [0], 30, 9000);

        expect(await detectApmAnomalies(again)).toBe(1);
        expect(await anomalyRows('apm_p95_ms')).toHaveLength(2);
    });

    test('without feedback the same repeat is reported', async () => {
        const first = new Date();
        await addBaseline('apm_p95_ms', 100, 10);
        await addTraffic(first, [0], 30, 2000);
        await detectApmAnomalies(first);

        // Normal latency closes the incident, then the spike comes back.
        const normal = later(first, 10);
        await addTraffic(normal, [0], 30, 100);
        await detectApmAnomalies(normal);

        const again = later(first, 60);
        await addTraffic(again, [0], 30, 2000);

        expect(await detectApmAnomalies(again)).toBe(1);
        expect(await anomalyRows('apm_p95_ms')).toHaveLength(2);
    });

    test('an open expected incident that gets worse is reopened', async () => {
        const first = new Date();
        await addBaseline('apm_p95_ms', 100, 10);
        await addTraffic(first, [0], 30, 2000);
        await detectApmAnomalies(first);

        const [incident] = await anomalyRows('apm_p95_ms');
        await setStatus(incident.id, 'expected');
        await pool.query(
            `UPDATE anomalies SET notified_at = NOW() WHERE id = $1`,
            [incident.id]
        );

        // Latency gets much worse before any normal reading closes it.
        const worse = later(first, 1);
        await addTraffic(worse, [0], 30, 9000);
        await detectApmAnomalies(worse);

        const rows = await anomalyRows('apm_p95_ms');

        expect(rows).toHaveLength(1);
        expect(rows[0].status).toBe('open');
        expect(rows[0].notified_at).toBeNull();
        expect(rows[0].ended_at).toBeNull();
    });

    test('an outage no worse than one marked expected is not opened again', async () => {
        const first = new Date();
        await addBaseline('apm_throughput_drop', 40, 5);
        await addTraffic(first, [1, 2, 3, 4, 5, 6], 40);

        expect(await detectApmAnomalies(first)).toBe(1);

        const [incident] = await anomalyRows('apm_throughput_drop');
        await setStatus(incident.id, 'expected');

        // Traffic returns, which closes the incident.
        const back = later(first, 10);
        await addTraffic(back, [0], 40);
        await detectApmAnomalies(back);

        // A second outage of the same size, long after the first one.
        const second = later(first, 120);
        await addTraffic(second, [1, 2, 3, 4, 5, 6], 40);

        expect(await detectApmAnomalies(second)).toBe(0);
        expect(await anomalyRows('apm_throughput_drop')).toHaveLength(1);
    });

    test('a bigger outage than the marked one is opened', async () => {
        const first = new Date();
        await addBaseline('apm_throughput_drop', 40, 5);
        await addTraffic(first, [1, 2, 3, 4, 5, 6], 40);
        await detectApmAnomalies(first);

        const [incident] = await anomalyRows('apm_throughput_drop');
        await setStatus(incident.id, 'expected');

        const back = later(first, 10);
        await addTraffic(back, [0], 40);
        await detectApmAnomalies(back);

        // The route is now far busier, so its loss is a much bigger drop.
        const second = later(first, 120);
        await addTraffic(second, [1, 2, 3, 4, 5, 6], 120);

        expect(await detectApmAnomalies(second)).toBe(1);
        expect(await anomalyRows('apm_throughput_drop')).toHaveLength(2);
    });

    test('a partial drop marked expected reopens when the route goes fully silent', async () => {
        const first = new Date();
        await addBaseline('apm_throughput_drop', 40, 5);
        await addTraffic(first, [0], 20);

        expect(await detectApmAnomalies(first)).toBe(1);

        const [incident] = await anomalyRows('apm_throughput_drop');
        await setStatus(incident.id, 'expected');
        await pool.query(
            `UPDATE anomalies SET notified_at = NOW() WHERE id = $1`,
            [incident.id]
        );

        // Nothing at all arrives any more.
        await detectApmAnomalies(later(first, 10));

        const [row] = await anomalyRows('apm_throughput_drop');

        expect(Number(row.value)).toBe(0);
        expect(row.status).toBe('open');
        expect(row.notified_at).toBeNull();
    });
});
