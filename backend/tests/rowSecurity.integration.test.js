// The database itself separates accounts: a query with no owner filter, run for
// one account, returns only that account's rows.
const pool = require('../src/config/db');
const { runAsTenant } = require('../src/config/tenant');

const EMAILS = ['rls-a@example.com', 'rls-b@example.com'];
const clean = () => pool.query('DELETE FROM users WHERE email = ANY($1)', [EMAILS]);
const users = [];
const hosts = [];

beforeAll(async () => {
    await clean();
    for (const [index, email] of EMAILS.entries()) {
        const user = await pool.query(
            'INSERT INTO users (email, password) VALUES ($1, $2) RETURNING id', [email, 'x']);
        const host = await pool.query(
            'INSERT INTO hosts (name, api_key_hash, user_id) VALUES ($1, $2, $3) RETURNING id',
            [`rls-host-${index}`, `rls-key-${index}`, user.rows[0].id]);
        await pool.query(
            'INSERT INTO metrics (host_id, cpu_usage, memory_usage, disk_usage) VALUES ($1, 1, 1, 1)',
            [host.rows[0].id]);
        users.push(user.rows[0].id);
        hosts.push(host.rows[0].id);
    }
});

afterAll(async () => {
    await clean();
    await pool.end();
});

const asFirst = (work) => runAsTenant(users[0], work);
const ids = (result) => result.rows.map((row) => row.id ?? row.host_id);

test('an unfiltered query sees only its own rows, including child tables', async () => {
    await asFirst(async () => {
        const own = await pool.query('SELECT id FROM hosts WHERE id = ANY($1)', [hosts]);
        const samples = await pool.query('SELECT host_id FROM metrics WHERE host_id = ANY($1)', [hosts]);
        expect(ids(own)).toEqual([hosts[0]]);
        expect(ids(samples)).toEqual([hosts[0]]);
    });
});

test('another account\'s rows cannot be changed or added', async () => {
    await asFirst(async () => {
        const updated = await pool.query("UPDATE hosts SET name = 'taken' WHERE id = $1", [hosts[1]]);
        expect(updated.rowCount).toBe(0);
        await expect(pool.query(
            'INSERT INTO metrics (host_id, cpu_usage, memory_usage, disk_usage) VALUES ($1, 1, 1, 1)',
            [hosts[1]]
        )).rejects.toThrow(/row-level security/);
    });
});

test('transactions are limited too, and the restriction ends with them', async () => {
    await asFirst(async () => {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const own = await client.query('SELECT id FROM hosts WHERE id = ANY($1)', [hosts]);
            await client.query('COMMIT');
            expect(ids(own)).toEqual([hosts[0]]);
        } finally {
            client.release();
        }
    });

    for (let i = 0; i < 12; i += 1) {
        const all = await pool.query('SELECT id FROM hosts WHERE id = ANY($1)', [hosts]);
        expect(all.rowCount).toBe(2);
    }
});

test('every table that belongs to an account has a policy', async () => {
    const { rows } = await pool.query(`
        SELECT c.relname FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
          AND NOT c.relrowsecurity
          AND c.relname NOT IN
              ('users', 'job_runs', 'job_leases', 'rate_limit_hits', 'metric_rollup_alert_state',
               'schema_migrations')
    `);
    expect(rows.map((row) => row.relname)).toEqual([]);
});
