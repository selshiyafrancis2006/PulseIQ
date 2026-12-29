// Brings the database up to date and records what has been applied.
//   npm run migrate
//   npm run migrate -- --baseline <file>   mark files up to <file> as already run
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'migrations');
// The last file written before this runner existed.
const LAST_UNTRACKED = '20261231_status_page_tier3.sql';

const read = (file) => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');

async function columnExists(client, table, column) {
    const result = await client.query(
        `SELECT 1 FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`,
        [table, column]
    );
    return result.rows.length > 0;
}

// True for a database made by the last init.sql that had no tracking.
async function isCurrentUntracked(client) {
    const last = read(path.join(DIR, LAST_UNTRACKED));
    const tables = [...last.matchAll(/CREATE TABLE(?: IF NOT EXISTS)?\s+(\w+)/gi)]
        .map((match) => match[1]);

    for (const table of tables) {
        const found = await client.query('SELECT to_regclass($1) AS name', [table]);
        if (!found.rows[0].name) return false;
    }

    const hasMinuteMask = await columnExists(client, 'metric_rollups_5m', 'minute_mask');
    const hasDefaultRuleProvenance = await columnExists(client, 'alert_rules', 'is_default');

    return hasMinuteMask && hasDefaultRuleProvenance;
}

async function record(client, files) {
    for (const file of files) {
        await client.query(
            'INSERT INTO schema_migrations (name) VALUES ($1) ON CONFLICT DO NOTHING',
            [file]
        );
    }
}

async function migrate(client, { baseline = null, log = console.log } = {}) {
    const files = fs.readdirSync(DIR).filter((file) => file.endsWith('.sql')).sort();

    if (baseline && baseline !== 'all' && !files.includes(baseline)) {
        throw new Error(`No migration named ${baseline}`);
    }

    // Two processes starting together must not both apply a file.
    await client.query("SELECT pg_advisory_lock(hashtext('pulseiq:migrate'))");

    try {
        // The schema files assume UTC, whatever the database's default is.
        await client.query("SET TIME ZONE 'UTC'");

        const tracked = (await client.query("SELECT to_regclass('schema_migrations') AS name"))
            .rows[0].name;
        const installed = (await client.query("SELECT to_regclass('users') AS name"))
            .rows[0].name;
        const applied = tracked
            ? (await client.query('SELECT name FROM schema_migrations')).rows.map((row) => row.name)
            : [];
        let done = new Set(applied);

        if (!installed) {
            await client.query(read(path.join(ROOT, 'init.sql')));
        } else if (!done.size && !baseline && !(await isCurrentUntracked(client))) {
            throw new Error(
                'This database predates migration tracking and is not up to date. ' +
                'Run: npm run migrate -- --baseline <last file in backend/migrations you applied>'
            );
        }

        await client.query(
            `CREATE TABLE IF NOT EXISTS schema_migrations (
                name TEXT PRIMARY KEY,
                applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )`
        );

        if (!installed) {
            await record(client, files);
            log('Created the database schema.');
            return [];
        }

        if (!done.size) {
            const upTo = baseline === 'all' ? files.at(-1) : baseline || LAST_UNTRACKED;
            const old = files.filter((file) => file <= upTo);
            await record(client, old);
            done = new Set(old);
            log(`Marked ${old.length} migrations as already applied.`);
        }

        const pending = files.filter((file) => !done.has(file));

        for (const file of pending) {
            try {
                await client.query(read(path.join(DIR, file)));
                await record(client, [file]);
                log(`Applied ${file}`);
            } catch (error) {
                await client.query('ROLLBACK').catch(() => {});
                throw error;
            }
        }
        return pending;
    } finally {
        await client.query('RESET TIME ZONE');
        await client.query("SELECT pg_advisory_unlock(hashtext('pulseiq:migrate'))");
    }
}

async function run(args = []) {
    const pool = require('../src/config/db');
    const at = args.indexOf('--baseline');

    if (at !== -1 && !args[at + 1]) throw new Error('--baseline needs a file name or "all"');

    const client = await pool.connect();

    try {
        await migrate(client, { baseline: at === -1 ? null : args[at + 1] });
    } finally {
        client.release();
    }
}

module.exports = { migrate, run };

if (require.main === module) {
    run(process.argv.slice(2))
        .catch((error) => {
            console.error(error.message);
            process.exitCode = 1;
        })
        .finally(() => require('../src/config/db').end());
}
