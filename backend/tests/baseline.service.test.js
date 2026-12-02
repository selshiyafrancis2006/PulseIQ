jest.mock('../src/config/db', () => ({
    query: jest.fn(),
    connect: jest.fn()
}));

const pool = require('../src/config/db');
const {
    detectHourlyAnomalies,
    detectFastAnomalies,
    runHourlyAnomalyDetection
} = require('../src/services/baseline.service');

const candidate = (overrides = {}) => ({
    host_id: 1,
    bucket_start: '2026-11-23T10:00:00.000Z',
    metric_name: 'cpu_usage',
    value: 95,
    baseline_mean: 40,
    baseline_stddev: 10,
    ...overrides
});

const createClient = (candidateRows = [], incidentOutcome = 'detected') => {
    const query = jest.fn(async (sql) => {
        if (sql.includes('pg_advisory_xact_lock')) {
            return { rows: [] };
        }

        if (sql.includes('FROM metric_rollups_1h')) {
            return { rows: candidateRows };
        }

        if (sql.includes('WITH target AS')) {
            return {
                rows: incidentOutcome ? [{ outcome: incidentOutcome }] : []
            };
        }

        return { rows: [], rowCount: 1 };
    });

    return { query };
};

describe('detectHourlyAnomalies', () => {
    test('requires a database client with query()', async () => {
        await expect(detectHourlyAnomalies()).rejects.toThrow(
            'A database client with query() is required'
        );
    });

    test('acquires the detection lock and returns zero counts without candidates', async () => {
        const client = createClient();

        await expect(detectHourlyAnomalies(client)).resolves.toEqual({
            examined: 0,
            detected: 0,
            extended: 0,
            guarded: 0
        });

        expect(client.query).toHaveBeenCalledTimes(2);
        expect(client.query.mock.calls[0][0]).toContain(
            'pg_advisory_xact_lock'
        );
        expect(client.query.mock.calls[1][0]).toContain(
            'FROM metric_rollups_1h'
        );
    });

    test('does not create an incident for a normal reading', async () => {
        const client = createClient([
            candidate({ value: 55 })
        ]);

        const result = await detectHourlyAnomalies(client);

        expect(result).toEqual({
            examined: 1,
            detected: 0,
            extended: 0,
            guarded: 0
        });

        expect(client.query).toHaveBeenCalledTimes(3);
        expect(client.query.mock.calls[2][0]).toContain(
            'INSERT INTO anomaly_detection_buckets'
        );
    });

    test('counts a guarded reading without creating an incident', async () => {
        const client = createClient([
            candidate({ metric_name: 'network_in', value: 1300, baseline_mean: 1000, baseline_stddev: 10 })
        ]);

        const result = await detectHourlyAnomalies(client);

        expect(result).toEqual({
            examined: 1,
            detected: 0,
            extended: 0,
            guarded: 1
        });

        expect(client.query).toHaveBeenCalledTimes(3);
        expect(client.query.mock.calls[2][0]).toContain(
            'INSERT INTO anomaly_detection_buckets'
        );
    });

    test('creates an incident for a reading beyond the anomaly threshold', async () => {
        const client = createClient([candidate()], 'detected');

        const result = await detectHourlyAnomalies(client);

        expect(result).toEqual({
            examined: 1,
            detected: 1,
            extended: 0,
            guarded: 0
        });

        expect(client.query).toHaveBeenCalledTimes(4);

        const incidentSql = client.query.mock.calls[2][0];

        expect(incidentSql).toContain('WITH target AS');
        expect(incidentSql).toContain('INSERT INTO anomalies');
        expect(incidentSql).toContain('ended_at');
        expect(incidentSql).toContain('severity');
        expect(incidentSql).toContain('source');

        expect(client.query.mock.calls[3][0]).toContain(
            'INSERT INTO anomaly_detection_buckets'
        );
    });

    test('counts an existing incident extension separately', async () => {
        const client = createClient([candidate()], 'extended');

        const result = await detectHourlyAnomalies(client);

        expect(result).toEqual({
            examined: 1,
            detected: 0,
            extended: 1,
            guarded: 0
        });
    });

    test('does not count an incident when insertion is skipped', async () => {
        const client = createClient([candidate()], null);

        const result = await detectHourlyAnomalies(client);

        expect(result).toEqual({
            examined: 1,
            detected: 0,
            extended: 0,
            guarded: 0
        });
    });

    test('marks invalid candidate values as processed', async () => {
        const client = createClient([
            candidate({ value: Number.NaN })
        ]);

        const result = await detectHourlyAnomalies(client);

        expect(result.examined).toBe(1);
        expect(result.detected).toBe(0);
        expect(client.query).toHaveBeenCalledTimes(3);
        expect(client.query.mock.calls[2][0]).toContain(
            'INSERT INTO anomaly_detection_buckets'
        );
    });

    test('uses the configured baseline freshness limit', async () => {
        const previous = process.env.ANOMALY_BASELINE_MAX_AGE_MINUTES;

        try {
            process.env.ANOMALY_BASELINE_MAX_AGE_MINUTES = '45';

            const client = createClient();
            await detectHourlyAnomalies(client);

            const [sql, params] = client.query.mock.calls[1];

            expect(sql).toContain(
                "NOW() - ($2::int * INTERVAL '1 minute')"
            );
            expect(params[1]).toBe(45);
        } finally {
            if (previous === undefined) {
                delete process.env.ANOMALY_BASELINE_MAX_AGE_MINUTES;
            } else {
                process.env.ANOMALY_BASELINE_MAX_AGE_MINUTES = previous;
            }
        }
    });

    test('scans completed buckets using the configured warmup and freshness parameters', async () => {
        const client = createClient([
            candidate({ bucket_start: '2026-11-23T08:00:00.000Z' }),
            candidate({ bucket_start: '2026-11-23T09:00:00.000Z' }),
            candidate({ bucket_start: '2026-11-23T10:00:00.000Z' })
        ]);

        const result = await detectHourlyAnomalies(client);

        expect(result.examined).toBe(3);

        const [sql, params] = client.query.mock.calls[1];

        expect(sql).toContain("NOW() - INTERVAL '7 days'");
        expect(sql).toContain("date_trunc('hour', NOW())");
        expect(sql).toContain('ORDER BY r.host_id, metric_values.metric_name, r.bucket_start');
        expect(params).toHaveLength(3);
        expect(params[2]).toBe(14);
        expect(sql).toContain("f.status IN ('expected', 'not_anomaly')");
    });
});

describe('detectFastAnomalies', () => {
    const now = new Date('2026-11-23T10:17:00.000Z');

    const fastRows = (values = [100, 110, 120]) =>
        values.map((value, index) => ({
            host_id: 1,
            bucket_start: new Date(
                Date.parse('2026-11-23T10:00:00.000Z') +
                index * 5 * 60 * 1000
            ).toISOString(),
            metric_name: 'cpu_usage',
            value,
            baseline_mean: 40,
            baseline_stddev: 10
        }));

    const createFastClient = (rows = [], outcome = 'detected') => {
        const query = jest.fn(async (sql) => {
            if (sql.includes('pg_advisory_xact_lock')) {
                return { rows: [] };
            }

            if (sql.includes('FROM metric_rollups_5m')) {
                return { rows };
            }

            if (sql.includes('WITH target AS')) {
                return {
                    rows: outcome ? [{ outcome }] : []
                };
            }

            return { rows: [] };
        });

        return { query };
    };

    test('requires a database client with query()', async () => {
        await expect(detectFastAnomalies()).rejects.toThrow(
            'A database client with query() is required'
        );
    });

    test('returns an empty summary without querying when fast detection is disabled', async () => {
        const previous = process.env.ANOMALY_FAST_PATH_ENABLED;

        try {
            process.env.ANOMALY_FAST_PATH_ENABLED = 'false';

            await jest.isolateModulesAsync(async () => {
                const isolatedService = require('../src/services/baseline.service');
                const client = { query: jest.fn() };

                expect(isolatedService.anomalyConfig.fast.enabled).toBe(false);

                const result = await isolatedService.detectFastAnomalies(client, now);

                expect(result).toEqual({
                    examined: 0,
                    detected: 0,
                    extended: 0,
                    guarded: 0
                });
                expect(client.query).not.toHaveBeenCalled();
            });
        } finally {
            if (previous === undefined) {
                delete process.env.ANOMALY_FAST_PATH_ENABLED;
            } else {
                process.env.ANOMALY_FAST_PATH_ENABLED = previous;
            }
        }
    });
    test('detects a complete consecutive anomalous window', async () => {
        const client = createFastClient(fastRows(), 'detected');

        const result = await detectFastAnomalies(client, now);

        expect(result).toEqual({
            examined: 1,
            detected: 1,
            extended: 0,
            guarded: 0
        });

        expect(client.query).toHaveBeenCalledTimes(3);
        expect(client.query.mock.calls[0][0]).toContain(
            'pg_advisory_xact_lock'
        );

        const [sql, params] = client.query.mock.calls[1];

        expect(sql).toContain('FROM metric_rollups_5m');
        expect(params[0]).toEqual(new Date('2026-11-23T10:00:00.000Z'));
        expect(params[1]).toEqual(new Date('2026-11-23T10:15:00.000Z'));
    });

    test('skips an incomplete window', async () => {
        const client = createFastClient(fastRows().slice(0, 2));

        const result = await detectFastAnomalies(client, now);

        expect(result).toEqual({
            examined: 0,
            detected: 0,
            extended: 0,
            guarded: 0
        });

        expect(client.query).toHaveBeenCalledTimes(2);
    });

    test('skips a window with a missing intermediate bucket', async () => {
        const rows = fastRows();
        rows[1].bucket_start = '2026-11-23T10:10:00.000Z';

        const client = createFastClient(rows);

        const result = await detectFastAnomalies(client, now);

        expect(result.examined).toBe(0);
        expect(result.detected).toBe(0);
        expect(client.query).toHaveBeenCalledTimes(2);
    });

    test('does not detect when every bucket is not anomalous', async () => {
        const client = createFastClient(fastRows([100, 41, 120]));

        const result = await detectFastAnomalies(client, now);

        expect(result).toEqual({
            examined: 1,
            detected: 0,
            extended: 0,
            guarded: 0
        });

        expect(client.query).toHaveBeenCalledTimes(2);
    });

    test('counts a minimum-ratio guard', async () => {
        const rows = fastRows([1300, 1300, 1300]).map(row => ({
            ...row,
            metric_name: 'network_in',
            baseline_mean: 1000,
            baseline_stddev: 10
        }));

        const client = createFastClient(rows);

        const result = await detectFastAnomalies(client, now);

        expect(result).toEqual({
            examined: 1,
            detected: 0,
            extended: 0,
            guarded: 1
        });

        expect(client.query).toHaveBeenCalledTimes(2);
    });

    test('records the bucket with the largest absolute z-score', async () => {
        const client = createFastClient(
            fastRows([100, 110, 150]),
            'detected'
        );

        await detectFastAnomalies(client, now);

        const [sql, params] = client.query.mock.calls[2];

        expect(sql).toContain('WITH target AS');
        expect(params[0]).toBe(1);
        expect(params[1]).toBe('cpu_usage');
        expect(params[2]).toEqual(new Date('2026-11-23T10:00:00.000Z'));
        expect(params[5]).toBe(150);
        expect(params[10]).toBe('fast');
    });

    test('counts an extension of an existing incident', async () => {
        const client = createFastClient(fastRows(), 'extended');

        const result = await detectFastAnomalies(client, now);

        expect(result).toEqual({
            examined: 1,
            detected: 0,
            extended: 1,
            guarded: 0
        });
    });
});
describe('runHourlyAnomalyDetection', () => {
    const createTransactionClient = (failOn) => ({
        query: jest.fn(async (sql) => {
            if (failOn && sql.includes(failOn)) {
                throw new Error('boom');
            }

            return { rows: [], rowCount: 0 };
        }),
        release: jest.fn()
    });

    beforeEach(() => {
        pool.connect.mockReset();
    });

    test('runs detection in its own transaction and commits', async () => {
        const client = createTransactionClient();
        pool.connect.mockResolvedValue(client);

        const summary = await runHourlyAnomalyDetection();

        expect(summary).toEqual({
            examined: 0,
            detected: 0,
            extended: 0,
            guarded: 0
        });

        const statements = client.query.mock.calls.map(([sql]) => sql);

        expect(statements[0]).toBe('BEGIN');
        expect(statements).toContainEqual(
            expect.stringContaining('pg_advisory_xact_lock')
        );
        expect(statements[statements.length - 1]).toBe('COMMIT');
        expect(client.release).toHaveBeenCalledTimes(1);
    });

    test('rolls back, releases the client and rethrows when detection fails', async () => {
        const client = createTransactionClient('FROM metric_rollups_1h');
        pool.connect.mockResolvedValue(client);

        await expect(runHourlyAnomalyDetection()).rejects.toThrow('boom');

        const statements = client.query.mock.calls.map(([sql]) => sql);

        expect(statements).toContainEqual('ROLLBACK');
        expect(statements).not.toContain('COMMIT');
        expect(client.release).toHaveBeenCalledTimes(1);
    });
});
