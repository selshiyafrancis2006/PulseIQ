const eventBus = require('./eventBus.service');

let wss;

function setWSS(serverWSS) {

    wss = serverWSS;

}

function broadcastMetrics(data) {
    deliverMetrics(data);
    eventBus.publish('metrics', data);
}

function deliverMetrics(data) {
    if (!wss) return;

    const message = JSON.stringify(data);

    wss.clients.forEach(client => {
        if (
            client.readyState === 1 &&
            Number(client.hostId) === Number(data.host_id) &&
            client.channel !== 'processes'
        ) {
            client.send(message);
        }
    });
}

// Tells open Processes pages that a host has a new snapshot. Only a notice is
// sent; the page reads the data through the authenticated REST endpoint.
function broadcastProcesses(notice) {
    deliverProcesses(notice);
    eventBus.publish('processes', notice);
}

function deliverProcesses({ host_id: hostId, collected_at: collectedAt }) {

    if (!wss) return;

    const message = JSON.stringify({
        type: 'processes',
        host_id: hostId,
        collected_at: collectedAt
    });

    wss.clients.forEach((client) => {

        if (
            client.readyState === 1 &&
            client.channel === 'processes' &&
            client.hostId === hostId
        ) {

            client.send(message);

        }

    });

}

// Tells a user's open Logs pages that new logs exist. Only a notice is sent,
// at most one a second per user; the page reads the rows through the API.
const LOG_NOTICE_MS = 1000;
const logNotices = new Map();

function sendLogNotice(userId) {
    wss?.clients.forEach((client) => {
        if (client.readyState === 1 && client.channel === 'logs' && client.userId === userId) {
            client.send(JSON.stringify({ type: 'logs' }));
        }
    });
}

function notifyLogs(userId) {
    const waiting = logNotices.get(userId);

    if (waiting) {
        waiting.again = true;
        return;
    }

    const state = { again: false };

    logNotices.set(userId, state);
    sendLogNotice(userId);
    eventBus.publish('logs', { userId });
    setTimeout(() => {
        logNotices.delete(userId);
        if (state.again) notifyLogs(userId);
    }, LOG_NOTICE_MS).unref?.();
}

// Drops a user's open sockets. Clients reconnect, and only a current token is
// accepted again.
function closeUserSockets(userId) {
    terminateUserSockets(userId);
    eventBus.publish('close-user', { userId });
}

function terminateUserSockets(userId) {
    wss?.clients.forEach((client) => {
        if (client.userId === userId || client.actorId === userId) client.terminate();
    });
}

// Events from other backend instances.
eventBus.subscribe('metrics', deliverMetrics);
eventBus.subscribe('processes', deliverProcesses);
eventBus.subscribe('logs', ({ userId }) => sendLogNotice(userId));
eventBus.subscribe('close-user', ({ userId }) => terminateUserSockets(userId));
// A request to close sockets may have been missed, so everyone signs in again.
eventBus.subscribe('reconnected', () => {
    wss?.clients.forEach((client) => client.terminate());
});

module.exports = {
    closeUserSockets,
    notifyLogs,
    setWSS,
    broadcastMetrics,
    broadcastProcesses
};