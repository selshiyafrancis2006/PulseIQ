let wss;

function setWSS(serverWSS) {

    wss = serverWSS;

}

function broadcastMetrics(data) {
    if (!wss) {
        console.log('[WS DEBUG] Server not initialized');
        return;
    }

    const clients = [...wss.clients];
    let sent = 0;

    console.log('[WS DEBUG] Metric broadcast', {
        metricHostId: data.host_id,
        metricHostIdType: typeof data.host_id,
        clientCount: clients.length,
        clients: clients.map(client => ({
            readyState: client.readyState,
            hostId: client.hostId,
            hostIdType: typeof client.hostId,
            channel: client.channel
        }))
    });

    clients.forEach(client => {
        if (
            client.readyState === 1 &&
            Number(client.hostId) === Number(data.host_id) &&
            client.channel !== 'processes'
        ) {
            client.send(JSON.stringify(data));
            sent += 1;
        }
    });

    console.log('[WS DEBUG] Metric broadcast complete', { sent });
}

// Tells open Processes pages that a host has a new snapshot. Only a notice is
// sent; the page reads the data through the authenticated REST endpoint.
function broadcastProcesses({ host_id: hostId, collected_at: collectedAt }) {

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
    setTimeout(() => {
        logNotices.delete(userId);
        if (state.again) notifyLogs(userId);
    }, LOG_NOTICE_MS).unref?.();
}

// Drops a user's open sockets. Clients reconnect, and only a current token is
// accepted again.
function closeUserSockets(userId) {
    wss?.clients.forEach((client) => {
        if (client.userId === userId) client.terminate();
    });
}

module.exports = {
    closeUserSockets,
    notifyLogs,
    setWSS,
    broadcastMetrics,
    broadcastProcesses
};