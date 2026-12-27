// Times log search with and without the trigram index.
//
//   node scripts/benchmarkLogSearch.js [rows]
//
// Uses the DB_* settings and only runs on a database whose name ends in _bench.
// Create it and load init.sql first. The rows it adds are removed afterwards.
require('dotenv').config();

const pool = require('../src/config/db');
const logs = require('../src/services/logs.service');
const { parseLogQuery } = require('../src/utils/logQuery');

const ROWS = Number(process.argv[2]) || 1000000;
const RUNS = 5;
const CASES = [
    ['rare word (100 matches)', { search: 'needlexyz' }],
    ['uncommon word (1%)', { search: 'timeout' }],
    ['common word (most rows)', { search: 'request' }],
    ['no match', { search: 'qqqnothing' }],
    ['attribute @order_id', { search: '@order_id:123456' }]
];

async function median(action) {
    const times = [];

    for (let i = 0; i < RUNS; i += 1) {
        const start = process.hrtime.bigint();
        await action();
        times.push(Number(process.hrtime.bigint() - start) / 1e6);
    }

    return times.sort((a, b) => a - b)[Math.floor(RUNS / 2)].toFixed(1);
}

async function measure(userId) {
    const results = [];

    for (const [name, query] of CASES) {
        const filters = parseLogQuery({ range: '7d', ...query });

        results.push({
            name,
            list: await median(() => logs.getLogs(userId, filters)),
            count: await median(() => logs.countLogs(userId, filters))
        });
    }

    return results;
}

async function main() {
    const { rows: [{ db }] } = await pool.query('SELECT current_database() AS db');

    if (!db.endsWith('_bench')) throw new Error(`Refusing to run on "${db}": use a *_bench database`);

    const { rows: [user] } = await pool.query(
        `INSERT INTO users (email, password)
         VALUES ('bench-' || md5(random()::text) || '@test.dev', 'x') RETURNING id`
    );

    try {
        console.log(`Inserting ${ROWS} rows...`);
        await pool.query(
            `INSERT INTO logs (level, service, source, message, created_at, user_id, attributes)
             SELECT CASE WHEN i % 20 = 0 THEN 'ERROR' ELSE 'INFO' END,
                    'service-' || (i % 10), 'bench',
                    CASE WHEN i % ($2::int / 100) = 0 THEN 'needlexyz '
                         WHEN i % 100 = 1 THEN 'upstream timeout '
                         ELSE '' END || 'request ' || md5(i::text) || ' handled',
                    NOW() - (i::float / $2) * INTERVAL '6 days', $1,
                    jsonb_build_object('order_id', i)
             FROM generate_series(1, $2::int) AS i`,
            [user.id, ROWS]
        );
        await pool.query('VACUUM ANALYZE logs');

        const indexed = await measure(user.id);

        await pool.query('DROP INDEX idx_logs_search_trgm; DROP INDEX idx_logs_attributes');
        const plain = await measure(user.id);

        console.log('\n| Search (7d range) | List, indexed | List, no index | Count, indexed | Count, no index |');
        console.log('| --- | --- | --- | --- | --- |');
        indexed.forEach((row, i) => console.log(
            `| ${row.name} | ${row.list} ms | ${plain[i].list} ms | ${row.count} ms | ${plain[i].count} ms |`
        ));
    } finally {
        // Puts the indexes back and removes the benchmark rows.
        const sql = require('fs').readFileSync(
            require('path').join(__dirname, '../migrations/20261227_logs_search_alerts.sql'), 'utf8'
        );

        await pool.query('DELETE FROM users WHERE id = $1', [user.id]);
        await pool.query(sql);
    }
}

main()
    .catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    })
    .finally(() => pool.end());
