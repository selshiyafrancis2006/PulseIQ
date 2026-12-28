const pool = require('../src/config/db');
const { migrate } = require('../scripts/migrate');

// Each case works in its own empty schema of the test database.
let client;
const schema = `migrate_${process.pid}`;
const log = () => {};

beforeAll(async () => {
    client = await pool.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
});

afterAll(async () => {
    await client.query(`DROP SCHEMA ${schema} CASCADE`);
    client.release(true);
    await pool.end();
});

test('refuses an untracked database that is behind', async () => {
    await client.query('CREATE TABLE users (id SERIAL PRIMARY KEY)');

    await expect(migrate(client, { log })).rejects.toThrow('--baseline');
});

test('applies only what follows the baseline, and only once', async () => {
    // Represent a table already present at the selected baseline.
    await client.query('CREATE TABLE alert_rules (id SERIAL PRIMARY KEY)');
    await client.query('CREATE TABLE maintenance_windows (id SERIAL PRIMARY KEY)');
    const applied = await migrate(client, { baseline: '20261231_status_page_tier3.sql', log });

    expect(applied).toContain('20270101_password_reset.sql');
    expect(applied).toContain('20270102_reconcile_alert_rule_provenance.sql');

    const column = await client.query(
        "SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'alert_rules' AND column_name = 'is_default'",
        [schema]
    );
    expect(column.rows).toHaveLength(1);
    expect(await migrate(client, { log })).toEqual([]);
});
