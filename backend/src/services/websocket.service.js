let wss;

function setWSS(serverWSS) {

    wss = serverWSS;

}

function broadcastMetrics(data) {

    if (!wss) {

        console.log(
            'WebSocket server not initialized'
        );

        return;

    }

    wss.clients.forEach((client) => {

        if (
            client.readyState === 1 &&
            client.hostId === data.host_id &&
            // Process-page sockets get only process notices
            client.channel !== 'processes'
        ) {

            client.send(
                JSON.stringify(data)
            );

        }

    });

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

module.exports = {
    setWSS,
    broadcastMetrics,
    broadcastProcesses
};