// Job locks are held for as long as a job runs. They have their own pool, so
// that a job holding its lock can never starve the queries it needs to finish.
const { Pool } = require('pg');
const db = require('./db');

const pool = new Pool({
    ...db.connection,
    max: 20,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10000,
    allowExitOnIdle: true
});

pool.on('error', (error) => {
    console.error('Job lock pool error:', error.message);
});

module.exports = pool;
