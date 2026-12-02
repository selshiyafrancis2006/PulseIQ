const {
    setWSS,
    broadcastMetrics,
    broadcastProcesses
} = require('../src/services/websocket.service');

const client = (hostId, channel) => ({
    readyState: 1,
    hostId,
    channel,
    send: jest.fn()
});

test('process notices and metric samples go to separate sockets of that host', () => {
    const processes = client(1, 'processes');
    const metrics = client(1, 'metrics');
    const otherHost = client(2, 'processes');

    setWSS({ clients: new Set([processes, metrics, otherHost]) });

    broadcastProcesses({ host_id: 1, collected_at: '2026-12-02T10:00:00.000Z' });

    expect(JSON.parse(processes.send.mock.calls[0][0])).toEqual({
        type: 'processes',
        host_id: 1,
        collected_at: '2026-12-02T10:00:00.000Z'
    });
    expect(metrics.send).not.toHaveBeenCalled();
    expect(otherHost.send).not.toHaveBeenCalled();

    broadcastMetrics({ host_id: 1, cpu_usage: 5 });

    expect(metrics.send).toHaveBeenCalledTimes(1);
    expect(processes.send).toHaveBeenCalledTimes(1);
});
