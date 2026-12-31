// How many hosts and samples per second one backend and database handle.
// Starts the real server, registers hosts and sends metric samples over HTTP as
// agents do, so sign-in, rate limiting, storage and alert rules are all paid.
//
//   node scripts/benchmarkScale.js [--hosts 100,500,1000] [--seconds 60] [--interval 5]
//
// Uses the DB_* settings and only runs on a database whose name ends in _bench.
// Create it and load init.sql first. The account it adds is removed afterwards.
require('dotenv').config({ quiet: true });

const crypto = require('crypto');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { Pool } = require('pg');
const { hashApiKey } = require('../src/utils/apiKey');

const option = (name, fallback) => {
    const at = process.argv.indexOf(`--${name}`);
    return at === -1 ? fallback : process.argv[at + 1];
};

const STEPS = String(option('hosts', '100,500,1000')).split(',').map(Number);
const SECONDS = Number(option('seconds', 60));
const INTERVAL = Number(option('interval', 5));
const CONCURRENCY = Number(option('concurrency', 50));
const PORT = Number(option('port', 5077));
const BASE = `http://127.0.0.1:${PORT}`;
// A step holds only if nearly every sample arrived, on time and quickly.
const P95_LIMIT_MS = 1000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const percentile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] || 0;

async function send(key, result) {
    const started = performance.now();

    try {
        const response = await fetch(`${BASE}/api/agent/metrics`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-API-Key': key },
            body: JSON.stringify({
                cpu_usage: 20 + Math.random() * 30,
                memory_usage: 40,
                disk_usage: 50,
                network_in: 100,
                network_out: 50,
                sample_id: crypto.randomUUID(),
                collected_at: new Date().toISOString()
            }),
            signal: AbortSignal.timeout(30000)
        });
        await response.arrayBuffer();

        if (response.ok) result.times.push(performance.now() - started);
        else result.failures[response.status] = (result.failures[response.status] || 0) + 1;
    } catch {
        result.failures.network = (result.failures.network || 0) + 1;
    }
}

function report(label, result, seconds) {
    const times = result.times.sort((a, b) => a - b);
    const failed = Object.values(result.failures).reduce((sum, n) => sum + n, 0);

    return {
        label,
        offered: result.offered ?? '-',
        stored: (times.length / seconds).toFixed(1),
        p50: percentile(times, 0.5).toFixed(0),
        p95: percentile(times, 0.95).toFixed(0),
        p99: percentile(times, 0.99).toFixed(0),
        failed: failed ? `${failed} ${JSON.stringify(result.failures)}` : '0'
    };
}

// Each host sends once per interval, spread evenly, like a fleet of agents.
async function paced(keys) {
    const result = { times: [], failures: {}, offered: (keys.length / INTERVAL).toFixed(1) };
    const total = Math.round((keys.length * SECONDS) / INTERVAL);
    const gap = (INTERVAL * 1000) / keys.length;
    const pending = new Set();
    const started = performance.now();

    for (let i = 0; i < total; i += 1) {
        const wait = started + i * gap - performance.now();
        if (wait > 1) await sleep(wait);

        const request = send(keys[i % keys.length], result).finally(() => pending.delete(request));
        pending.add(request);
    }

    await Promise.all(pending);
    const elapsed = Math.max(SECONDS, (performance.now() - started) / 1000);
    const row = report(`${keys.length} hosts`, result, elapsed);
    row.held = result.times.length >= total * 0.999 &&
        Number(row.p95) <= P95_LIMIT_MS && elapsed <= SECONDS * 1.1;
    return row;
}

// As many as possible: the ceiling.
async function saturate(keys) {
    const result = { times: [], failures: {} };
    const started = performance.now();
    const until = started + SECONDS * 1000;
    let next = 0;

    await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
        while (performance.now() < until) await send(keys[next++ % keys.length], result);
    }));

    return report(`maximum (${CONCURRENCY} at once)`, result, (performance.now() - started) / 1000);
}

async function startServer() {
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
        env: {
            ...process.env,
            PORT: String(PORT),
            JWT_SECRET: process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex'),
            // Every simulated agent comes from this one address.
            AGENT_IP_RATE_LIMIT: '100000000'
        },
        stdio: ['ignore', 'ignore', 'pipe']
    });
    let errors = '';
    child.stderr.on('data', (chunk) => { errors = (errors + chunk).slice(-2000); });

    for (let i = 0; i < 100; i += 1) {
        if (child.exitCode !== null) throw new Error(`Server stopped:\n${errors}`);
        try {
            await fetch(`${BASE}/`);
            return child;
        } catch {
            await sleep(200);
        }
    }

    child.kill();
    throw new Error(`Server did not start:\n${errors}`);
}

async function main() {
    if (!String(process.env.DB_NAME).endsWith('_bench')) {
        throw new Error('DB_NAME must end in _bench');
    }

    const db = new Pool({
        host: process.env.DB_HOST,
        port: process.env.DB_PORT,
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME,
        max: 2
    });
    const server = await startServer();
    const email = `bench-${Date.now()}@example.com`;

    try {
        // Through the API, so the account gets the default alert rules.
        const registered = await fetch(`${BASE}/api/auth/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password: crypto.randomBytes(12).toString('hex') })
        });
        if (!registered.ok) throw new Error(`Registration answered ${registered.status}`);

        const keys = Array.from({ length: Math.max(...STEPS) }, () => crypto.randomBytes(24).toString('hex'));
        await db.query(
            `INSERT INTO hosts (name, api_key_hash, user_id)
             SELECT 'bench-' || n, hash, (SELECT id FROM users WHERE email = $2)
             FROM unnest($1::text[]) WITH ORDINALITY AS k(hash, n)`,
            [keys.map(hashApiKey), email]
        );

        console.log(`${os.cpus().length} CPU, ${(os.totalmem() / 1024 ** 3).toFixed(1)} GB; ` +
            `server, database and load generator on this machine; ${SECONDS}s per step, ` +
            `one sample per host every ${INTERVAL}s\n`);

        const rows = [];
        for (const count of STEPS) {
            rows.push(await paced(keys.slice(0, count)));
            console.error(`done: ${count} hosts`);
        }
        rows.push(await saturate(keys));

        console.log('| Load | Offered/s | Stored/s | p50 ms | p95 ms | p99 ms | Failed | Held |');
        console.log('|---|---|---|---|---|---|---|---|');
        for (const r of rows) {
            const held = r.held === undefined ? '-' : r.held ? 'yes' : 'no';
            console.log(`| ${r.label} | ${r.offered} | ${r.stored} | ${r.p50} | ${r.p95} | ${r.p99} | ${r.failed} | ${held} |`);
        }
    } finally {
        await db.query('DELETE FROM users WHERE email = $1', [email]);
        await db.end();
        server.kill();
    }
}

main().catch((error) => {
    console.error(error.message);
    process.exit(1);
});
