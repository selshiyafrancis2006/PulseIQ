const {
    app,
    pool,
    request,
    resetDb,
    createUser,
    authHeader
} = require('./helpers');

const metricsQueryService = require('../src/services/metricsQuery.service');
const {
    RAW_RETENTION_DAYS,
    ROLLUP_5M_RETENTION_DAYS,
    ROLLUP_1H_RETENTION_DAYS
} = require('../src/services/metricRollup.service');

let userA;
let userB;
let hostA;

async function registerHost(token, name) {
    const res = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(token))
        .send({ name });

    expect(res.status).toBe(201);
    return res.body.id;
}

// Inserts one raw metric row "secondsAgo" seconds in the past.
async function insertRaw(hostId, secondsAgo, cpu, extra = {}) {
    await pool.query(
        `INSERT INTO metrics
            (host_id, timestamp, cpu_usage, memory_usage, disk_usage, network_in, network_out)
         VALUES ($1, NOW() - ($2 || ' seconds')::interval, $3, $4, $5, $6, $7)`,
        [
            hostId,
            String(secondsAgo),
            cpu,
            extra.memory ?? 40,
            extra.disk ?? 50,
            extra.netIn ?? 1000,
            extra.netOut ?? 2000
        ]
    );
}

async function insertRawAt(hostId, timestamp, values = {}) {
    await pool.query(
        `INSERT INTO metrics
            (host_id, timestamp, collected_at,
             cpu_usage, memory_usage, disk_usage, network_in, network_out)
         VALUES ($1, $2::timestamptz, $2::timestamptz, $3, $4, $5, $6, $7)`,
        [
            hostId,
            timestamp,
            values.cpu ?? 40,
            values.memory ?? 50,
            values.disk ?? 60,
            values.netIn ?? 1000,
            values.netOut ?? 2000
        ]
    );
}

beforeAll(async () => {
    await resetDb();

    userA = await createUser();
    userB = await createUser();

    hostA = await registerHost(userA.token, 'metrics-host-a');
    await registerHost(userA.token, 'metrics-host-a2');
});

afterAll(async () => {
    await pool.end();
});

beforeEach(async () => {
    await pool.query('TRUNCATE custom_metrics, metrics, metric_rollups_5m, metric_rollups_1h RESTART IDENTITY');
});

// Start of the bucket "bucketsAgo" buckets before the current one, in ms.

// ===== Step 3: min/max on rollup ranges =====
describe('GET /api/metrics - raw ranges carry no min/max', () => {
    test('raw ranges have no min/max fields', async () => {
        await insertRaw(hostA, 10, 33);

        const res = await request(app)
            .get(`/api/metrics?host_id=${hostA}&range=5m`)
            .set(authHeader(userA.token));

        expect(res.status).toBe(200);
        expect(res.body).toHaveLength(1);
        expect(res.body[0].cpu_usage).toBe(33);
        expect(res.body[0]).not.toHaveProperty('cpu_usage_min');
        expect(res.body[0]).not.toHaveProperty('cpu_usage_max');
    });
});
// ===== end Step 3 =====
// ===== Gap 5: query API aggregation on rollup sources =====
describe('GET /api/metrics/query - rollup aggregation', () => {
    async function insertQueryRollup(table, hostId, bucketStart, sampleCount, values) {
        await pool.query(
            `INSERT INTO ${table}
                (host_id, bucket_start,
                 cpu_usage_avg, cpu_usage_min, cpu_usage_max,
                 memory_usage_avg, memory_usage_min, memory_usage_max,
                 disk_usage_avg, disk_usage_min, disk_usage_max,
                 network_in_avg, network_in_min, network_in_max,
                 network_out_avg, network_out_min, network_out_max,
                 sample_count)
             VALUES (
                 $1, $2::timestamptz,
                 $3, $4, $5,
                 $6, $7, $8,
                 $9, $10, $11,
                 $12, $13, $14,
                 $15, $16, $17,
                 $18
             )`,
            [
                hostId,
                bucketStart,
                values.cpu.avg, values.cpu.min, values.cpu.max,
                values.memory.avg, values.memory.min, values.memory.max,
                values.disk.avg, values.disk.min, values.disk.max,
                values.networkIn.avg, values.networkIn.min, values.networkIn.max,
                values.networkOut.avg, values.networkOut.min, values.networkOut.max,
                sampleCount
            ]
        );
    }

    const firstBucket = {
        cpu: { avg: 10, min: 5, max: 20 },
        memory: { avg: 20, min: 15, max: 30 },
        disk: { avg: 30, min: 25, max: 40 },
        networkIn: { avg: 100, min: 90, max: 200 },
        networkOut: { avg: 200, min: 180, max: 300 }
    };

    const secondBucket = {
        cpu: { avg: 40, min: 35, max: 50 },
        memory: { avg: 50, min: 45, max: 60 },
        disk: { avg: 60, min: 55, max: 70 },
        networkIn: { avg: 400, min: 390, max: 500 },
        networkOut: { avg: 800, min: 780, max: 900 }
    };

    const cases = [
        {
            label: '5-minute rollups',
            table: 'metric_rollups_5m',
            ageDays: 4,
            step: '15m',
            stepMs: 15 * 60 * 1000,
            bucketOffsetMs: 5 * 60 * 1000,
            firstCount: 2,
            secondCount: 8,
            averages: {
                cpu_usage: 34,
                memory_usage: 44,
                disk_usage: 54,
                network_in: 340,
                network_out: 680
            }
        },
        {
            label: 'hourly rollups',
            table: 'metric_rollups_1h',
            ageDays: 10,
            step: '6h',
            stepMs: 6 * 60 * 60 * 1000,
            bucketOffsetMs: 60 * 60 * 1000,
            firstCount: 3,
            secondCount: 7,
            averages: {
                cpu_usage: 31,
                memory_usage: 41,
                disk_usage: 51,
                network_in: 310,
                network_out: 620
            }
        }
    ];

    test.each(cases)('$label calculate sample-count-weighted averages', async (config) => {
        const fromMs = Math.floor(
            (Date.now() - config.ageDays * 24 * 60 * 60 * 1000) / config.stepMs
        ) * config.stepMs;

        const from = new Date(fromMs);
        const secondTimestamp = new Date(fromMs + config.bucketOffsetMs);
        const to = new Date(fromMs + config.stepMs);

        await insertQueryRollup(
            config.table, hostA, from.toISOString(),
            config.firstCount, firstBucket
        );
        await insertQueryRollup(
            config.table, hostA, secondTimestamp.toISOString(),
            config.secondCount, secondBucket
        );

        const query = new URLSearchParams({
            host_ids: String(hostA),
            from: from.toISOString(),
            to: to.toISOString(),
            step: config.step,
            agg: 'avg'
        });

        const res = await request(app)
            .get('/api/metrics/query?' + query.toString())
            .set(authHeader(userA.token));

        expect(res.status).toBe(200);
        expect(res.body.data).toHaveLength(1);
        expect(res.body.data[0]).toEqual(expect.objectContaining({
            host_id: hostA,
            timestamp: from.toISOString(),
            ...config.averages
        }));
    });

    test.each(cases)('$label calculate minimum values from bucket minima', async (config) => {
        const fromMs = Math.floor(
            (Date.now() - config.ageDays * 24 * 60 * 60 * 1000) / config.stepMs
        ) * config.stepMs;

        const from = new Date(fromMs);
        const secondTimestamp = new Date(fromMs + config.bucketOffsetMs);
        const to = new Date(fromMs + config.stepMs);

        await insertQueryRollup(
            config.table, hostA, from.toISOString(),
            config.firstCount, firstBucket
        );
        await insertQueryRollup(
            config.table, hostA, secondTimestamp.toISOString(),
            config.secondCount, secondBucket
        );

        const query = new URLSearchParams({
            host_ids: String(hostA),
            from: from.toISOString(),
            to: to.toISOString(),
            step: config.step,
            agg: 'min'
        });

        const res = await request(app)
            .get('/api/metrics/query?' + query.toString())
            .set(authHeader(userA.token));

        expect(res.status).toBe(200);
        expect(res.body.data).toHaveLength(1);
        expect(res.body.data[0]).toEqual(expect.objectContaining({
            host_id: hostA,
            timestamp: from.toISOString(),
            cpu_usage: 5,
            memory_usage: 15,
            disk_usage: 25,
            network_in: 90,
            network_out: 180
        }));
    });

    test.each(cases)('$label calculate maximum values from bucket maxima', async (config) => {
        const fromMs = Math.floor(
            (Date.now() - config.ageDays * 24 * 60 * 60 * 1000) / config.stepMs
        ) * config.stepMs;

        const from = new Date(fromMs);
        const secondTimestamp = new Date(fromMs + config.bucketOffsetMs);
        const to = new Date(fromMs + config.stepMs);

        await insertQueryRollup(
            config.table, hostA, from.toISOString(),
            config.firstCount, firstBucket
        );
        await insertQueryRollup(
            config.table, hostA, secondTimestamp.toISOString(),
            config.secondCount, secondBucket
        );

        const query = new URLSearchParams({
            host_ids: String(hostA),
            from: from.toISOString(),
            to: to.toISOString(),
            step: config.step,
            agg: 'max'
        });

        const res = await request(app)
            .get('/api/metrics/query?' + query.toString())
            .set(authHeader(userA.token));

        expect(res.status).toBe(200);
        expect(res.body.data).toHaveLength(1);
        expect(res.body.data[0]).toEqual(expect.objectContaining({
            host_id: hostA,
            timestamp: from.toISOString(),
            cpu_usage: 50,
            memory_usage: 60,
            disk_usage: 70,
            network_in: 500,
            network_out: 900
        }));
    });
    test('combines hourly, 5-minute, and raw sources in one query', async () => {
        const hourMs = 60 * 60 * 1000;
        const toMs = Math.floor(Date.now() / hourMs) * hourMs;
        const fromMs = toMs - 12 * 24 * hourMs;

        const from = new Date(fromMs);
        const to = new Date(toMs);
        const hourlyTimestamp = new Date(fromMs + hourMs);
        const fiveMinuteTimestamp = new Date(toMs - 5 * 24 * hourMs);
        const rawTimestamp = new Date(toMs - 24 * hourMs);

        await insertQueryRollup(
            'metric_rollups_1h',
            hostA,
            hourlyTimestamp.toISOString(),
            2,
            firstBucket
        );

        await insertQueryRollup(
            'metric_rollups_5m',
            hostA,
            fiveMinuteTimestamp.toISOString(),
            4,
            secondBucket
        );

        await insertRawAt(hostA, rawTimestamp.toISOString(), {
            cpu: 70,
            memory: 71,
            disk: 72,
            netIn: 730,
            netOut: 740
        });

        const query = new URLSearchParams({
            host_ids: String(hostA),
            from: from.toISOString(),
            to: to.toISOString(),
            step: '1h',
            agg: 'avg'
        });

        const res = await request(app)
            .get('/api/metrics/query?' + query.toString())
            .set(authHeader(userA.token));

        expect(res.status).toBe(200);
        expect(res.body.data).toHaveLength(3);

        const pointsByTimestamp = new Map(
            res.body.data.map(point => [
                new Date(point.timestamp).getTime(),
                point
            ])
        );

        expect(pointsByTimestamp.size).toBe(3);

        expect(pointsByTimestamp.get(hourlyTimestamp.getTime())).toEqual(
            expect.objectContaining({
                host_id: hostA,
                cpu_usage: 10,
                memory_usage: 20,
                disk_usage: 30,
                network_in: 100,
                network_out: 200
            })
        );

        expect(pointsByTimestamp.get(fiveMinuteTimestamp.getTime())).toEqual(
            expect.objectContaining({
                host_id: hostA,
                cpu_usage: 40,
                memory_usage: 50,
                disk_usage: 60,
                network_in: 400,
                network_out: 800
            })
        );

        expect(pointsByTimestamp.get(rawTimestamp.getTime())).toEqual(
            expect.objectContaining({
                host_id: hostA,
                cpu_usage: 70,
                memory_usage: 71,
                disk_usage: 72,
                network_in: 730,
                network_out: 740
            })
        );
    });
    test('splits exact retention cutovers into adjacent non-overlapping source ranges', () => {
        const now = Date.UTC(2026, 0, 15, 12, 34, 56);
        const dayMs = 24 * 60 * 60 * 1000;
        const fiveMinuteMs = 5 * 60 * 1000;
        const hourMs = 60 * 60 * 1000;

        const rawCutover = Math.ceil(
            (now - RAW_RETENTION_DAYS * dayMs) / fiveMinuteMs
        ) * fiveMinuteMs;

        const hourlyCutover = Math.ceil(
            (now - ROLLUP_5M_RETENTION_DAYS * dayMs) / hourMs
        ) * hourMs;

        const from = new Date(hourlyCutover - hourMs);
        const to = new Date(rawCutover + fiveMinuteMs);

        const segments = metricsQueryService.getQuerySources(from, to, now);

        expect(segments).toHaveLength(3);
        expect(segments.map(segment => segment.source.type)).toEqual([
            '1h',
            '5m',
            'raw'
        ]);

        expect(segments[0].from.getTime()).toBe(from.getTime());
        expect(segments[0].to.getTime()).toBe(hourlyCutover);

        expect(segments[1].from.getTime()).toBe(hourlyCutover);
        expect(segments[1].to.getTime()).toBe(rawCutover);

        expect(segments[2].from.getTime()).toBe(rawCutover);
        expect(segments[2].to.getTime()).toBe(to.getTime());

        expect(segments[0].to.getTime()).toBe(segments[1].from.getTime());
        expect(segments[1].to.getTime()).toBe(segments[2].from.getTime());
    });
});
// ===== End Gap 5 rollup aggregation tests =====

describe('GET /api/metrics/rollup-health - admin access', () => {
    const originalAdminIds = process.env.PULSEIQ_ADMIN_USER_IDS;

    afterEach(() => {
        if (originalAdminIds === undefined) {
            delete process.env.PULSEIQ_ADMIN_USER_IDS;
        } else {
            process.env.PULSEIQ_ADMIN_USER_IDS = originalAdminIds;
        }
    });

    async function getUserId(user) {
        const result = await pool.query(
            'SELECT id FROM users WHERE email = $1',
            [user.email]
        );

        expect(result.rows).toHaveLength(1);
        return String(result.rows[0].id);
    }

    test('rejects requests without authentication', async () => {
        const res = await request(app)
            .get('/api/metrics/rollup-health');

        expect(res.status).toBe(401);
    });

    test('denies authenticated users when no admin IDs are configured', async () => {
        delete process.env.PULSEIQ_ADMIN_USER_IDS;

        const res = await request(app)
            .get('/api/metrics/rollup-health')
            .set(authHeader(userA.token));

        expect(res.status).toBe(403);
        expect(res.body).toEqual({ error: 'Forbidden' });
    });

    test('denies authenticated users who are not in the admin allowlist', async () => {
        const userBId = await getUserId(userB);
        process.env.PULSEIQ_ADMIN_USER_IDS = userBId;

        const res = await request(app)
            .get('/api/metrics/rollup-health')
            .set(authHeader(userA.token));

        expect(res.status).toBe(403);
        expect(res.body).toEqual({ error: 'Forbidden' });
    });

    test('allows an authenticated user whose ID is in the admin allowlist', async () => {
        const userAId = await getUserId(userA);
        process.env.PULSEIQ_ADMIN_USER_IDS = userAId;

        const res = await request(app)
            .get('/api/metrics/rollup-health')
            .set(authHeader(userA.token));

        expect(res.status).toBe(200);
        expect(res.body).toHaveProperty('checkedAt');
        expect(res.body).toHaveProperty('jobs');
        expect(Object.keys(res.body.jobs)).toEqual(
            expect.arrayContaining(['5m', '1h', 'cleanup'])
        );
    });
});

describe('GET /api/metrics/custom - access and validation', () => {
    const buildQuery = (overrides = {}) => {
        const to = new Date(Date.now() - 1000);
        const from = new Date(to.getTime() - 60 * 60 * 1000);

        return new URLSearchParams({
            host_id: String(hostA),
            metric_name: 'disk.usage',
            from: from.toISOString(),
            to: to.toISOString(),
            step: '5m',
            agg: 'avg',
            ...overrides
        }).toString();
    };

    test('rejects a request without a token', async () => {
        const res = await request(app)
            .get('/api/metrics/custom?' + buildQuery());

        expect(res.status).toBe(401);
    });

    test.each([
        'host_id',
        'metric_name',
        'from',
        'to',
        'step',
        'agg'
    ])('returns 400 when %s is missing', async (parameter) => {
        const params = new URLSearchParams(buildQuery());
        params.delete(parameter);

        const res = await request(app)
            .get('/api/metrics/custom?' + params.toString())
            .set(authHeader(userA.token));

        expect(res.status).toBe(400);
    });

    test.each([
        ['invalid host ID', { host_id: '1.5' }],
        ['invalid metric name', { metric_name: 'disk usage; DROP TABLE' }],
        ['invalid calendar date', { from: '2026-02-30T10:00:00.000Z' }],
        ['invalid timestamp', { to: 'not-a-date' }],
        ['future end timestamp', {
            to: new Date(Date.now() + 60 * 1000).toISOString()
        }],
        ['unsupported step', { step: 'banana' }],
        ['unsupported aggregation', { agg: 'median' }]
    ])('returns 400 for %s', async (_label, overrides) => {
        const res = await request(app)
            .get('/api/metrics/custom?' + buildQuery(overrides))
            .set(authHeader(userA.token));

        expect(res.status).toBe(400);
    });

    test('rejects a query outside custom metric retention', async () => {
        const to = new Date(Date.now() - 1000);
        const from = new Date(
            to.getTime() - (ROLLUP_1H_RETENTION_DAYS + 1) * 24 * 60 * 60 * 1000
        );

        const res = await request(app)
            .get('/api/metrics/custom?' + buildQuery({
                from: from.toISOString()
            }))
            .set(authHeader(userA.token));

        expect(res.status).toBe(400);
    });

    test('does not allow access to another user host', async () => {
        const foreignHost = await registerHost(
            userB.token,
            'custom-metrics-foreign-host'
        );

        const res = await request(app)
            .get('/api/metrics/custom?' + buildQuery({
                host_id: String(foreignHost)
            }))
            .set(authHeader(userA.token));

        expect(res.status).toBe(404);
    });

    test('returns an empty data array when no matching metrics exist', async () => {
        const res = await request(app)
            .get('/api/metrics/custom?' + buildQuery())
            .set(authHeader(userA.token));

        expect(res.status).toBe(200);
        expect(res.body.data).toEqual([]);
    });

    test('aggregates matching custom metric samples', async () => {
        const sampleId1 = '11111111-1111-4111-8111-111111111111';
        const sampleId2 = '22222222-2222-4222-8222-222222222222';

        await pool.query(
            `INSERT INTO custom_metrics
                (host_id, sample_id, metric_name, value, unit, tags, collected_at)
             VALUES
                ($1, $2::uuid, 'disk.usage', 40, 'percent',
                 '{"mount":"/"}'::jsonb, (date_bin('5 minutes', NOW(), TIMESTAMPTZ '1970-01-01 00:00:00+00') - INTERVAL '30 seconds')),
                ($1, $3::uuid, 'disk.usage', 60, 'percent',
                 '{"mount":"/"}'::jsonb, (date_bin('5 minutes', NOW(), TIMESTAMPTZ '1970-01-01 00:00:00+00') - INTERVAL '10 seconds'))`,
            [hostA, sampleId1, sampleId2]
        );

        const res = await request(app)
            .get('/api/metrics/custom?' + buildQuery())
            .set(authHeader(userA.token));

        expect(res.status).toBe(200);
        expect(res.body.data).toHaveLength(1);
        expect(Number(res.body.data[0].value)).toBe(50);
        expect(res.body.data[0].sample_count).toBe(2);
        expect(res.body.data[0].tags).toEqual({ mount: '/' });
        expect(res.body.aggregation).toBe('avg');
    });
});

describe('GET /api/metrics/custom/names - access and validation', () => {
    test('rejects a request without authentication', async () => {
        const res = await request(app)
            .get(`/api/metrics/custom/names?host_id=${hostA}`);

        expect(res.status).toBe(401);
    });

    test.each([
        ['missing', ''],
        ['non-numeric', 'abc'],
        ['zero', '0'],
        ['negative', '-1'],
        ['decimal', '1.5']
    ])('rejects %s host ID', async (_label, hostId) => {
        const query = hostId
            ? `?host_id=${hostId}`
            : '';

        const res = await request(app)
            .get(`/api/metrics/custom/names${query}`)
            .set(authHeader(userA.token));

        expect(res.status).toBe(400);
    });

    test('does not expose metric names belonging to another user host', async () => {
        const foreignHost = await registerHost(
            userB.token,
            'custom-names-foreign-host'
        );

        const res = await request(app)
            .get(`/api/metrics/custom/names?host_id=${foreignHost}`)
            .set(authHeader(userA.token));

        expect(res.status).toBe(404);
    });

    test('returns an empty metrics array when the host has no custom metrics', async () => {
        const res = await request(app)
            .get(`/api/metrics/custom/names?host_id=${hostA}`)
            .set(authHeader(userA.token));

        expect(res.status).toBe(200);
        expect(res.body.host_id).toBe(hostA);
        expect(res.body.metrics).toEqual([]);
    });

    test('returns distinct custom metric names, units and sample counts', async () => {
        const sampleIds = [
            '33333333-3333-4333-8333-333333333333',
            '44444444-4444-4444-8444-444444444444',
            '55555555-5555-4555-8555-555555555555'
        ];

        await pool.query(
            `INSERT INTO custom_metrics
                (host_id, sample_id, metric_name, value, unit, tags, collected_at)
             VALUES
                ($1, $2::uuid, 'disk.usage', 40, 'percent',
                 '{"mount":"/"}'::jsonb, (date_bin('5 minutes', NOW(), TIMESTAMPTZ '1970-01-01 00:00:00+00') - INTERVAL '30 seconds')),
                ($1, $3::uuid, 'disk.usage', 60, 'percent',
                 '{"mount":"/"}'::jsonb, (date_bin('5 minutes', NOW(), TIMESTAMPTZ '1970-01-01 00:00:00+00') - INTERVAL '10 seconds')),
                ($1, $4::uuid, 'system.load', 1.5, 'load',
                 '{}'::jsonb, NOW() - INTERVAL '30 seconds')`,
            [hostA, ...sampleIds]
        );

        const res = await request(app)
            .get(`/api/metrics/custom/names?host_id=${hostA}`)
            .set(authHeader(userA.token));

        expect(res.status).toBe(200);
        expect(res.body.host_id).toBe(hostA);
        expect(res.body.metrics).toHaveLength(2);

        expect(res.body.metrics).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    metric_name: 'disk.usage',
                    unit: 'percent',
                    sample_count: 2
                }),
                expect.objectContaining({
                    metric_name: 'system.load',
                    unit: 'load',
                    sample_count: 1
                })
            ])
        );
    });
});
