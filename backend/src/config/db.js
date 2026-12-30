const { Pool } = require('pg');
const path = require('path');
const dotenv = require('dotenv');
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

module.exports = pool;
module.exports.connection = connection;
