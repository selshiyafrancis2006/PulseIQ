const { Pool } = require('pg');
const path = require('path');
const dotenv = require('dotenv');
const { currentTenant } = require('./tenant');
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const positive = (value, fallback) => {
    const number = Number(value);

    return Number.isInteger(number) && number > 0 ? number : fallback;
};

const connection = {
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: process.env.DB_PORT,
};

// Every instance has its own pools, so PostgreSQL's max_connections (100 by
// default) has to cover all of them. See docs/scaling.md.
const pool = new Pool({
    ...connection,
    max: positive(process.env.DB_POOL_MAX, 10),
    idleTimeoutMillis: positive(process.env.DB_IDLE_TIMEOUT_MS, 30000),
    connectionTimeoutMillis: positive(process.env.DB_CONNECTION_TIMEOUT_MS, 5000),
});

// An idle connection that drops (database restart) must not end the process.
pool.on('error', (error) => {
    console.error('Database pool error:', error.message);
});

// Inside a signed-in request, connections act as the restricted role, so the
// row level security policies apply. See migrations/20270107_row_level_security.sql.
const rowSecurity = process.env.DB_ROW_SECURITY !== 'false';
const rawConnect = pool.connect.bind(pool);
const rawQuery = pool.query.bind(pool);

async function connectAsTenant(userId) {
    const client = await rawConnect();
    const release = client.release;

    try {
        await client.query(
            `SELECT set_config('role', 'pulseiq_tenant', false),
                    set_config('app.user_id', $1, false)`,
            [String(userId)]
        );
    } catch (error) {
        release(error);
        throw error;
    }

    // Cleared before the connection goes back. One that cannot be cleared is
    // closed instead of reused.
    client.release = (error) => {
        client.release = release;
        if (error) return release(error);
        client.query('RESET ROLE; RESET app.user_id').then(() => release(), release);
    };

    return client;
}

pool.connect = (callback) => {
    const userId = rowSecurity && currentTenant();
    // pool.query() passes a callback; it is handled below.
    return callback || !userId ? rawConnect(callback) : connectAsTenant(userId);
};

pool.query = (...args) => {
    const userId = rowSecurity && currentTenant();
    if (!userId) return rawQuery(...args);

    return connectAsTenant(userId).then(async (client) => {
        try {
            return await client.query(...args);
        } finally {
            client.release();
        }
    });
};

module.exports = pool;
module.exports.connection = connection;
