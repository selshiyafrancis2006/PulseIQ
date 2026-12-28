// Sample data for screenshots and demos, under its own account.
//   node scripts/seedDemo.js            create the account and a week of data
//   node scripts/seedDemo.js --reset    delete that account and create it again
//   node scripts/seedDemo.js --live     keep the demo hosts reporting (Ctrl+C stops)
const crypto = require('crypto');

// Creating the account signs a token that is thrown away. This keeps that
// working in a container whose real secret is set by docker-start.js.
process.env.JWT_SECRET ||= crypto.randomBytes(48).toString('hex');
const pool = require('../src/config/db');
const authService = require('../src/services/auth.service');
const { hashApiKey } = require('../src/utils/apiKey');

const EMAIL = 'demo@pulseiq.local';
const PASSWORD = process.env.DEMO_PASSWORD || 'pulseiq-demo';
const HOSTS = ['web-01', 'db-01'];
const MONITORS = [
    ['Website', 'https://example.com', 120],
    ['Public API', 'https://example.org', 210],
    ['Docs', 'https://example.net', 90]
];
// Demo keys are derived, so --live can find them again. Anyone who knows the
// demo password could send data as these hosts, which is fine for sample data.
const hostKey = (name) => `demo-${crypto.createHash('sha256').update(`${PASSWORD}:${name}`).digest('hex')}`;

async function seed(userId) {
    for (const name of HOSTS) {
        const { rows: [host] } = await pool.query(
            'INSERT INTO hosts (name, api_key_hash, user_id) VALUES ($1, $2, $3) RETURNING id',
            [name, hashApiKey(hostKey(name)), userId]
        );
        // One raw sample a minute for six hours.
        await pool.query(
            `INSERT INTO metrics (host_id, cpu_usage, memory_usage, disk_usage,
                                  network_in, network_out, timestamp, collected_at)
             SELECT $1, 30 + 20 * sin(n / 25.0) + 8 * random(), 55 + 5 * sin(n / 60.0) + 2 * random(),
                    61, 200 + 90 * random(), 120 + 60 * random(), t, t
             FROM generate_series(0, 360) n, LATERAL (SELECT NOW() - n * INTERVAL '1 minute' AS t) s`,
            [host.id]
        );
    }

    const monitorIds = [];
    for (const [name, url, base] of MONITORS) {
        const { rows: [monitor] } = await pool.query(
            'INSERT INTO monitors (name, url, user_id) VALUES ($1, $2, $3) RETURNING id',
            [name, url, userId]
        );
        monitorIds.push(monitor.id);
        await pool.query(
            `INSERT INTO monitor_results (monitor_id, status, response_time_ms, checked_at)
             SELECT $1, 'UP', ($2 + 30 * random())::int, NOW() - n * INTERVAL '1 minute'
             FROM generate_series(0, 180) n`,
            [monitor.id, base]
        );
        await pool.query(
            `INSERT INTO monitor_rollups_1h
                (monitor_id, bucket_start, total_checks, up_checks, avg_response_ms)
             SELECT $1, date_trunc('hour', NOW(), 'UTC') - n * INTERVAL '1 hour', 60,
                    CASE WHEN n IN (400, 401) THEN 40 ELSE 60 END,
                    $2 + 40 * sin(n / 7.0) + 20 * random()
             FROM generate_series(1, 2159) n`,
            [monitor.id, base]
        );
    }

    const { rows: [page] } = await pool.query(
        `INSERT INTO status_pages (user_id, slug, title, description, is_public, show_response_times)
         VALUES ($1, 'demo', 'Acme Cloud', 'Sample data from the PulseIQ demo.', TRUE, TRUE)
         RETURNING id`,
        [userId]
    );
    for (const [position, id] of monitorIds.entries()) {
        await pool.query(
            'INSERT INTO status_page_monitors (status_page_id, monitor_id, position) VALUES ($1, $2, $3)',
            [page.id, id, position]
        );
    }
    const { rows: [incident] } = await pool.query(
        `INSERT INTO status_page_incidents (status_page_id, title, impact, status, resolved_at)
         VALUES ($1, 'Slow API responses', 'minor', 'resolved', NOW() - INTERVAL '2 days')
         RETURNING id`,
        [page.id]
    );
    await pool.query(
        `INSERT INTO status_page_incident_updates (incident_id, status, message, created_at)
         VALUES ($1, 'investigating', 'Some API requests are slow.', NOW() - INTERVAL '51 hours'),
                ($1, 'resolved', 'A slow query was fixed.', NOW() - INTERVAL '2 days')`,
        [incident.id]
    );
}

const REQUIRED_TABLES = [
    'schema_migrations',
    'users',
    'hosts',
    'metrics',
    'monitors',
    'monitor_results',
    'monitor_rollups_1h',
    'status_pages',
    'status_page_monitors',
    'status_page_incidents',
    'status_page_incident_updates'
];

async function waitForSchema() {
    const deadline = Date.now() + 120000;
    let lastError = null;

    while (Date.now() < deadline) {
        try {
            const result = await pool.query(
                `SELECT table_name,
                        to_regclass('public.' || quote_ident(table_name)) AS relation
                 FROM unnest($1::text[]) AS required(table_name)`,
                [REQUIRED_TABLES]
            );

            const missing = result.rows
                .filter(row => !row.relation)
                .map(row => row.table_name);

            if (missing.length === 0) {
                console.log('Database and demo seed schema are ready.');
                return;
            }

            lastError = new Error(`Missing required tables: ${missing.join(', ')}`);
        } catch (error) {
            lastError = error;
        }

        await new Promise(resolve => setTimeout(resolve, 1000));
    }

    throw new Error(
        `Database schema did not become ready within 120 seconds. ${lastError?.message || ''}`
    );
}
async function reportOnce(apiUrl) {
    for (const name of HOSTS) {
        const wave = Math.sin(Date.now() / 60000);
        const response = await fetch(`${apiUrl}/api/agent/metrics`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-api-key': hostKey(name) },
            body: JSON.stringify({
                cpu_usage: 35 + 15 * wave + 5 * Math.random(),
                memory_usage: 55 + 3 * Math.random(),
                disk_usage: 61,
                network_in: 200 + 90 * Math.random(),
                network_out: 120 + 60 * Math.random()
            })
        });
        if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
    }
}

async function main() {
    if (process.argv.includes('--live')) {
        const apiUrl = process.env.DEMO_API_URL || 'http://localhost:5000';
        console.log(`Sending demo metrics to ${apiUrl} every 5 seconds`);
        await pool.end();
        setInterval(() => reportOnce(apiUrl).catch(err => console.error(err.message)), 5000);
        return;
    }

    await waitForSchema();

    if (process.argv.includes('--reset')) {
        await pool.query('DELETE FROM users WHERE email = $1', [EMAIL]);
    }
    const existing = await pool.query('SELECT 1 FROM users WHERE email = $1', [EMAIL]);
    if (existing.rows.length) {
        console.log('The demo account already exists. Use --reset to recreate it.');
    } else {
        await authService.register(EMAIL, PASSWORD);
        const { rows: [user] } = await pool.query('SELECT id FROM users WHERE email = $1', [EMAIL]);
        await seed(user.id);
        console.log(`Demo data created. Sign in as ${EMAIL} / ${PASSWORD}. Status page: /status/demo`);
    }
    await pool.end();
}

main().catch((err) => {
    console.error('Demo seed failed:', err.message);
    process.exit(1);
});
