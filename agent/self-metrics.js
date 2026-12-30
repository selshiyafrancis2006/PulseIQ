// What the agent itself costs the machine it runs on, sent with the other
// custom metrics (CUSTOM_METRICS_ENABLED=true).
function createSelfMetrics({
    memory = () => process.memoryUsage().rss,
    cpu = () => process.cpuUsage(),
    now = () => Date.now()
} = {}) {
    let previousCpu = cpu();
    let previousAt = now();

    return function collect(queueDepth) {
        const usage = cpu();
        const at = now();
        const elapsedMicros = (at - previousAt) * 1000;
        const usedMicros =
            usage.user + usage.system - previousCpu.user - previousCpu.system;

        previousCpu = usage;
        previousAt = at;

        const metric = (metric_name, value, unit) =>
            ({ metric_name, value, unit, tags: {} });

        return [
            metric('agent_memory_rss_bytes', memory(), 'bytes'),
            // Percent of one core since the previous sample.
            metric('agent_cpu_percent',
                elapsedMicros > 0
                    ? Number(Math.max(0, (usedMicros / elapsedMicros) * 100).toFixed(2))
                    : 0,
                '%'),
            metric('agent_queue_depth', queueDepth, 'samples')
        ];
    };
}

module.exports = { createSelfMetrics };
