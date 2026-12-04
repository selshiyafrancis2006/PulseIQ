const { Pool } = require('pg');

const configuredMax = Number.parseInt(process.env.API_TEST_LOCK_POOL_MAX, 10);
const configuredTimeout = Number.parseInt(
    process.env.API_TEST_LOCK_CONNECTION_TIMEOUT_MS,
    10
);

const pool = new Pool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: process.env.DB_PORT,
    max: Number.isInteger(configuredMax) && configuredMax >= 10
        ? configuredMax
        : 12,
    connectionTimeoutMillis:
        Number.isInteger(configuredTimeout) && configuredTimeout > 0
            ? configuredTimeout
            : 5000,
    idleTimeoutMillis: 30000,
    allowExitOnIdle: true
});

pool.on('error', error => {
    console.error('API test lock pool error:', error.message);
});

module.exports = pool;
