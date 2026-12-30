// Graceful shutdown: stop taking new work, finish what is in flight, then close
// connections. Anything still running at the deadline is cut off; claims and
// advisory locks it held expire or are freed, and another instance takes over.
let draining = false;

const isDraining = () => draining;

const timeoutMs = () => {
    const value = Number(process.env.SHUTDOWN_TIMEOUT_MS);

    return Number.isInteger(value) && value > 0 ? value : 20000;
};

async function shutdown({ server, wss }) {
    if (draining) return;
    draining = true;

    const cron = require('node-cron');
    const db = require('../config/db');
    const jobLockDb = require('../config/jobLockDb');
    const eventBus = require('./eventBus.service');
    const { waitForJobs } = require('./jobLock.service');

    for (const task of cron.getTasks().values()) await task.stop();

    // Stops accepting connections; resolves once open requests have finished.
    const closed = new Promise((resolve) => server.close(resolve));

    // "Going away": browsers reconnect, to another instance if there is one.
    wss.clients.forEach((client) => client.close(1001, 'Server shutting down'));
    server.closeIdleConnections();

    // A keep-alive connection becomes idle only after its last response.
    const sweep = setInterval(() => server.closeIdleConnections(), 200);
    sweep.unref();

    await Promise.all([closed, waitForJobs()]);
    clearInterval(sweep);

    await eventBus.stop();
    await Promise.allSettled([db.end(), jobLockDb.end()]);
}

function registerShutdown(parts) {
    for (const signal of ['SIGTERM', 'SIGINT']) {
        process.once(signal, () => {
            console.log(`${signal} received, shutting down`);

            setTimeout(() => {
                console.error('Shutdown timed out');
                process.exit(1);
            }, timeoutMs()).unref();

            shutdown(parts).then(
                () => {
                    console.log('Shutdown complete');
                    process.exit(0);
                },
                (error) => {
                    console.error('Shutdown failed:', error.message);
                    process.exit(1);
                }
            );
        });
    }
}

module.exports = { shutdown, registerShutdown, isDraining };
