const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createSelfMetrics } = require('./self-metrics');
const { markDelivered, isHealthy } = require('./health-file');

test('reports memory, CPU since the last sample and queue depth', () => {
    let time = 1000;
    let used = 0;
    const collect = createSelfMetrics({
        memory: () => 4096,
        cpu: () => ({ user: used, system: 0 }),
        now: () => time
    });

    time += 1000;
    used += 250000;

    assert.deepStrictEqual(
        collect(3).map(({ metric_name, value }) => [metric_name, value]),
        [['agent_memory_rss_bytes', 4096], ['agent_cpu_percent', 25], ['agent_queue_depth', 3]]
    );
});

test('is healthy only while deliveries are recent', (t) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-health-'));
    t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    const file = path.join(folder, 'health');

    assert.strictEqual(isHealthy({ file }), false);
    markDelivered(file);
    assert.strictEqual(isHealthy({ file }), true);
    assert.strictEqual(isHealthy({ file, now: Date.now() + 61000 }), false);
    assert.strictEqual(isHealthy({ file, now: Date.now() + 61000, intervalMs: 30000 }), true);
});
