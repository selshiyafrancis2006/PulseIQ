// Passes short notices between backend instances with PostgreSQL LISTEN/NOTIFY:
// live updates for sockets held by another instance, sockets to close and
// caches to clear.
const { randomUUID } = require('crypto');
const { Client } = require('pg');
const db = require('../config/db');
const { sharedStateEnabled } = require('../config/sharedState');

const CHANNEL = 'pulseiq_events';
// PostgreSQL rejects payloads of 8000 bytes or more.
const MAX_PAYLOAD_BYTES = 7900;
const RECONNECT_MS = 1000;

const instanceId = randomUUID();
const handlers = new Map();

let listener = null;
let retryTimer = null;
let stopped = true;
let connectedBefore = false;

function subscribe(type, handler) {
    handlers.set(type, handler);
}

function dispatch(type, data) {
    try {
        handlers.get(type)?.(data);
    } catch (error) {
        console.error(`Event "${type}" failed:`, error.message);
    }
}

function publish(type, data) {
    if (!sharedStateEnabled()) return;

    const payload = JSON.stringify({ from: instanceId, type, data });

    if (Buffer.byteLength(payload) > MAX_PAYLOAD_BYTES) {
        console.warn(`Event "${type}" is too large to share between instances`);
        return;
    }

    db.query('SELECT pg_notify($1, $2)', [CHANNEL, payload]).catch((error) => {
        console.error(`Could not share event "${type}":`, error.message);
    });
}

function onNotification({ payload }) {
    let message;

    try {
        message = JSON.parse(payload);
    } catch {
        return;
    }

    // The sending instance has already handled its own event.
    if (message.from !== instanceId) dispatch(message.type, message.data);
}

async function connect() {
    if (stopped) return;

    const client = new Client({ ...db.connection, connectionTimeoutMillis: 5000 });
    let lost = false;

    const retry = (error) => {
        if (lost || stopped) return;
        lost = true;
        if (error) console.error('Event listener disconnected:', error.message);
        client.end().catch(() => {});
        retryTimer = setTimeout(connect, RECONNECT_MS);
        retryTimer.unref?.();
    };

    client.on('error', retry);
    client.on('end', () => retry());
    client.on('notification', onNotification);

    try {
        await client.connect();
        await client.query(`LISTEN ${CHANNEL}`);
    } catch (error) {
        retry(error);
        return;
    }

    if (stopped) {
        await client.end().catch(() => {});
        return;
    }

    listener = client;

    // Notices sent while disconnected are gone.
    if (connectedBefore) dispatch('reconnected');
    connectedBefore = true;
}

async function start() {
    if (!sharedStateEnabled() || !stopped) return;

    stopped = false;
    await connect();
}

async function stop() {
    stopped = true;
    clearTimeout(retryTimer);
    const client = listener;
    listener = null;
    await client?.end().catch(() => {});
}

module.exports = { subscribe, publish, start, stop, instanceId };
