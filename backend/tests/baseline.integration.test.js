// Runs recomputeBaselines and detectHourlyAnomalies against the real test
// database. The unit tests in baseline.service.test.js mock the client, so
// they cannot catch SQL mistakes (LATERAL VALUES, the partial unique index
// used by ON CONFLICT, the processed-bucket anti-join).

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
    runHourlyAnomalyDetection
} = require('../src/services/baseline.service');

async function createHost() {
    const user = await createUser();

    const response = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name: `baseline-${Date.now()}-${Math.random()}` });

    expect(response.status).toBe(201);

    return response.body.id;
}

// Inserts one completed hourly bucket, `hoursAgo` hours before the start of
// the current hour (1 = the most recent completed hour).
async function insertBucket(hostId, hoursAgo, cpuAverage) {
    await pool.query(
        `INSERT INTO metric_rollups_1h
            (host_id, bucket_start, cpu_usage_avg, cpu_usage_min, cpu_usage_max, sample_count)
         VALUES
            ($1, date_trunc('hour', NOW()) - make_interval(hours => $2::int), $3, $3, $3, 720)`,
        [hostId, hoursAgo, cpuAverage]
    );
}

// Ordinary hourly averages around 30 with a small spread (about 1.4).
async function seedNormalBuckets(hostId, firstHoursAgo, count = 48) {
    for (let i = 0; i < count; i += 1) {
        await insertBucket(hostId, firstHoursAgo + i, 30 + Math.sin(i) * 2);
    }
}

async function runDetection() {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');
        const summary = await detectHourlyAnomalies(client);
        await client.query('COMMIT');
        return summary;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

async function anomalyRows(hostId) {
    const result = await pool.query(
        `SELECT metric_name, value, deviation_score
         FROM anomalies WHERE host_id = $1 ORDER BY bucket_start`,
        [hostId]
    );

    return result.rows;
}

const originalEnv = {
    cooldown: process.env.ANOMALY_COOLDOWN_MINUTES,
    maxAge: process.env.BASELINE_MAX_AGE_MINUTES
};

const restoreEnv = (name, value) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
};

afterAll(async () => {
    await pool.end();
});

beforeEach(async () => {
    await resetDb();
});

afterEach(() => {
    restoreEnv('ANOMALY_COOLDOWN_MINUTES', originalEnv.cooldown);
    restoreEnv('BASELINE_MAX_AGE_MINUTES', originalEnv.maxAge);
});

describe('recomputeBaselines (real database)', () => {
    test('stores a mean, spread and sample count for metrics with enough history', async () => {
        const hostId = await createHost();
        await seedNormalBuckets(hostId, 2, 48);

        await recomputeBaselines();

        const result = await pool.query(
            `SELECT metric_name, mean, stddev, sample_count
             FROM metric_baselines WHERE host_id = $1`,
            [hostId]
        );

        // Only CPU has data; the other four metric columns are NULL.
        expect(result.rows).toHaveLength(1);

        const baseline = result.rows[0];

        expect(baseline.metric_name).toBe('cpu_usage');
        expect(Number(baseline.sample_count)).toBe(48);
        expect(Number(baseline.mean)).toBeGreaterThan(29);
        expect(Number(baseline.mean)).toBeLessThan(31);
        // The spread is 1.4826 x the median absolute deviation, which is a
        // little wider than the plain standard deviation for this sine data.
        expect(Number(baseline.stddev)).toBeGreaterThan(1);
        expect(Number(baseline.stddev)).toBeLessThan(3);
    });

    test('does not create a baseline with fewer than 12 hourly samples', async () => {
        const hostId = await createHost();
        await seedNormalBuckets(hostId, 2, 11);

        await recomputeBaselines();

        const result = await pool.query(
            'SELECT 1 FROM metric_baselines WHERE host_id = $1',
            [hostId]
        );

        expect(result.rows).toHaveLength(0);
    });

    test('updates the existing baseline instead of adding a second row', async () => {
        const hostId = await createHost();
        await seedNormalBuckets(hostId, 2, 48);

        await recomputeBaselines();
        await recomputeBaselines();

        const result = await pool.query(
            'SELECT COUNT(*)::int AS count FROM metric_baselines WHERE host_id = $1',
            [hostId]
        );

        expect(result.rows[0].count).toBe(1);
    });
});

describe('detectHourlyAnomalies (real database)', () => {
    test('ordinary hourly values create no anomalies', async () => {
        const hostId = await createHost();
        await seedNormalBuckets(hostId, 2, 48);
        await recomputeBaselines();

        const summary = await runDetection();

        expect(summary.detected).toBe(0);
        expect(summary.examined).toBe(48);
        expect(await anomalyRows(hostId)).toHaveLength(0);
    });

    test('one extreme hour creates exactly one anomaly with a high deviation score', async () => {
        const hostId = await createHost();
        await seedNormalBuckets(hostId, 2, 48);
        await recomputeBaselines();
        await insertBucket(hostId, 1, 90);

        const summary = await runDetection();
        const rows = await anomalyRows(hostId);

        expect(summary.detected).toBe(1);
        expect(rows).toHaveLength(1);
        expect(rows[0].metric_name).toBe('cpu_usage');
        expect(Number(rows[0].value)).toBe(90);
        expect(Number(rows[0].deviation_score)).toBeGreaterThan(3);
    });

    test('running detection again does not re-examine or duplicate anything', async () => {
        const hostId = await createHost();
        await seedNormalBuckets(hostId, 2, 48);
        await recomputeBaselines();
        await insertBucket(hostId, 1, 90);

        await runDetection();
        const second = await runDetection();

        expect(second.examined).toBe(0);
        expect(second.detected).toBe(0);
        expect(await anomalyRows(hostId)).toHaveLength(1);
    });

    test('a sustained spike is reported once and the rest is suppressed by the cooldown', async () => {
        const hostId = await createHost();
        await seedNormalBuckets(hostId, 4, 48);
        await recomputeBaselines();

        // Three consecutive extreme hours.
        await insertBucket(hostId, 3, 90);
        await insertBucket(hostId, 2, 91);
        await insertBucket(hostId, 1, 92);

        const summary = await runDetection();

        expect(summary.detected).toBe(1);
        expect(summary.cooldownSuppressed).toBe(2);
        expect(await anomalyRows(hostId)).toHaveLength(1);
    });

    test('a second spike more than six hours later is reported separately', async () => {
        const hostId = await createHost();
        await seedNormalBuckets(hostId, 12, 48);
        await recomputeBaselines();

        await insertBucket(hostId, 10, 90);
        await insertBucket(hostId, 1, 91);

        const summary = await runDetection();

        expect(summary.detected).toBe(2);
        expect(summary.cooldownSuppressed).toBe(0);
        expect(await anomalyRows(hostId)).toHaveLength(2);
    });

    test('the current, still-filling hour is never examined', async () => {
        const hostId = await createHost();
        await seedNormalBuckets(hostId, 2, 48);
        await recomputeBaselines();

        await pool.query(
            `INSERT INTO metric_rollups_1h
                (host_id, bucket_start, cpu_usage_avg, cpu_usage_min, cpu_usage_max, sample_count)
             VALUES ($1, date_trunc('hour', NOW()), 99, 99, 99, 10)`,
            [hostId]
        );

        const summary = await runDetection();

        expect(summary.detected).toBe(0);
        expect(await anomalyRows(hostId)).toHaveLength(0);
    });
});

describe('baseline robustness (real database)', () => {
    test('past spikes do not inflate the baseline', async () => {
        const hostId = await createHost();
        await seedNormalBuckets(hostId, 10, 48);

        // Five earlier spikes that a plain mean/stddev would absorb.
        for (const hoursAgo of [3, 4, 5, 6, 7]) {
            await insertBucket(hostId, hoursAgo, 95);
        }

        await recomputeBaselines();

        const { rows } = await pool.query(
            'SELECT mean, stddev FROM metric_baselines WHERE host_id = $1',
            [hostId]
        );

        // Plain AVG would be about 37 and STDDEV about 18.
        expect(Number(rows[0].mean)).toBeGreaterThan(29);
        expect(Number(rows[0].mean)).toBeLessThan(32);
        expect(Number(rows[0].stddev)).toBeLessThan(4);
    });

    test('a spike is still caught after earlier spikes', async () => {
        const hostId = await createHost();
        await seedNormalBuckets(hostId, 10, 48);

        for (const hoursAgo of [3, 4, 5, 6, 7]) {
            await insertBucket(hostId, hoursAgo, 95);
        }

        await recomputeBaselines();
        await insertBucket(hostId, 1, 90);

        const summary = await runDetection();

        // With an inflated baseline (mean ~37, stddev ~18) 90 would score ~2.9.
        expect(summary.detected).toBeGreaterThanOrEqual(1);
        const rows = await anomalyRows(hostId);
        expect(rows.some((row) => Number(row.value) === 90)).toBe(true);
    });

    test('the newest completed hour does not count toward the baseline', async () => {
        const hostId = await createHost();
        await seedNormalBuckets(hostId, 2, 48);
        await insertBucket(hostId, 1, 90);

        await recomputeBaselines();

        const { rows } = await pool.query(
            'SELECT sample_count FROM metric_baselines WHERE host_id = $1',
            [hostId]
        );

        expect(Number(rows[0].sample_count)).toBe(48);
    });

    test('buckets that already produced an anomaly are excluded from the baseline', async () => {
        const hostId = await createHost();
        await seedNormalBuckets(hostId, 10, 48);
        await insertBucket(hostId, 5, 95);

        await pool.query(
            `INSERT INTO anomalies
                (host_id, metric_name, value, baseline_mean, baseline_stddev, deviation_score, bucket_start, timestamp)
             SELECT $1, 'cpu_usage', 95, 30, 1.4, 46, bucket_start, bucket_start
             FROM metric_rollups_1h WHERE host_id = $1 AND cpu_usage_avg = 95`,
            [hostId]
        );

        await recomputeBaselines();

        const { rows } = await pool.query(
            'SELECT sample_count FROM metric_baselines WHERE host_id = $1',
            [hostId]
        );

        expect(Number(rows[0].sample_count)).toBe(48);
    });

    test('a flat metric gets a zero spread instead of a failed baseline', async () => {
        const hostId = await createHost();

        for (let i = 0; i < 24; i += 1) {
            await insertBucket(hostId, 2 + i, 40);
        }

        await recomputeBaselines();

        const { rows } = await pool.query(
            'SELECT mean, stddev FROM metric_baselines WHERE host_id = $1',
            [hostId]
        );

        expect(Number(rows[0].mean)).toBe(40);
        expect(Number(rows[0].stddev)).toBe(0);
    });
});

describe('stale baselines (real database)', () => {
    test('a baseline is deleted when the host no longer has enough samples', async () => {
        const hostId = await createHost();
        await seedNormalBuckets(hostId, 2, 48);
        await recomputeBaselines();

        let result = await pool.query(
            'SELECT 1 FROM metric_baselines WHERE host_id = $1',
            [hostId]
        );
        expect(result.rows).toHaveLength(1);

        // The host stops reporting: its rollups age out.
        await pool.query('DELETE FROM metric_rollups_1h WHERE host_id = $1', [hostId]);
        await insertBucket(hostId, 2, 30);

        await recomputeBaselines();

        result = await pool.query(
            'SELECT 1 FROM metric_baselines WHERE host_id = $1',
            [hostId]
        );
        expect(result.rows).toHaveLength(0);
    });

    test('detection ignores a baseline that has not been refreshed recently', async () => {
        const hostId = await createHost();
        await seedNormalBuckets(hostId, 2, 48);
        await recomputeBaselines();
        await insertBucket(hostId, 1, 90);

        await pool.query(
            `UPDATE metric_baselines SET updated_at = NOW() - INTERVAL '5 hours' WHERE host_id = $1`,
            [hostId]
        );

        const summary = await runDetection();

        expect(summary.examined).toBe(0);
        expect(summary.detected).toBe(0);

        // Skipped buckets are not marked processed, so they are checked once
        // the baseline is fresh again.
        const processed = await pool.query(
            'SELECT 1 FROM anomaly_detection_buckets WHERE host_id = $1',
            [hostId]
        );
        expect(processed.rows).toHaveLength(0);

        await recomputeBaselines();
        const afterRefresh = await runDetection();

        expect(afterRefresh.detected).toBe(1);
    });

    test('BASELINE_MAX_AGE_MINUTES controls the freshness guard', async () => {
        const hostId = await createHost();
        await seedNormalBuckets(hostId, 2, 48);
        await recomputeBaselines();
        await insertBucket(hostId, 1, 90);

        await pool.query(
            `UPDATE metric_baselines SET updated_at = NOW() - INTERVAL '40 minutes' WHERE host_id = $1`,
            [hostId]
        );

        process.env.BASELINE_MAX_AGE_MINUTES = '30';
        expect((await runDetection()).examined).toBe(0);

        process.env.BASELINE_MAX_AGE_MINUTES = '60';
        expect((await runDetection()).detected).toBe(1);
    });
});

describe('anomaly cooldown (real database)', () => {
    test('ANOMALY_COOLDOWN_MINUTES is applied between buckets', async () => {
        process.env.ANOMALY_COOLDOWN_MINUTES = '120';

        const hostId = await createHost();
        await seedNormalBuckets(hostId, 6, 48);
        await recomputeBaselines();

        await insertBucket(hostId, 3, 90);
        await insertBucket(hostId, 2, 91);
        await insertBucket(hostId, 1, 92);

        const summary = await runDetection();

        // 3h ago is recorded; 2h ago is 60 min later (< 120) and suppressed;
        // 1h ago is 120 min after the first (not < 120) and recorded.
        expect(summary.detected).toBe(2);
        expect(summary.cooldownSuppressed).toBe(1);
    });

    test('a cooldown of 0 records every anomalous bucket', async () => {
        process.env.ANOMALY_COOLDOWN_MINUTES = '0';

        const hostId = await createHost();
        await seedNormalBuckets(hostId, 6, 48);
        await recomputeBaselines();

        await insertBucket(hostId, 3, 90);
        await insertBucket(hostId, 2, 91);
        await insertBucket(hostId, 1, 92);

        const summary = await runDetection();

        expect(summary.detected).toBe(3);
        expect(summary.cooldownSuppressed).toBe(0);
    });

    test('the cooldown does not depend on when detection runs', async () => {
        const hostId = await createHost();
        await seedNormalBuckets(hostId, 12, 48);
        await recomputeBaselines();

        await insertBucket(hostId, 10, 90);
        await insertBucket(hostId, 9, 91);

        // Recovery run long after the buckets: only the bucket gap matters.
        const summary = await runDetection();

        expect(summary.detected).toBe(1);
        expect(summary.cooldownSuppressed).toBe(1);
    });
});

describe('runHourlyAnomalyDetection (real database)', () => {
    test('commits its own transaction and keeps an earlier rollup commit intact', async () => {
        const hostId = await createHost();
        await seedNormalBuckets(hostId, 2, 48);
        await recomputeBaselines();
        await insertBucket(hostId, 1, 90);

        const summary = await runHourlyAnomalyDetection();

        expect(summary.detected).toBe(1);
        expect(await anomalyRows(hostId)).toHaveLength(1);

        // The rollup rows (committed separately) are untouched.
        const rollups = await pool.query(
            'SELECT COUNT(*)::int AS count FROM metric_rollups_1h WHERE host_id = $1',
            [hostId]
        );
        expect(rollups.rows[0].count).toBe(49);
    });
});
