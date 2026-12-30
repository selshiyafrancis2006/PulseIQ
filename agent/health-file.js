// The time of the last delivery, kept in a file for healthcheck.js.
const fs = require('fs');
const os = require('os');
const path = require('path');

const defaultFile = () =>
    process.env.HEALTH_FILE || path.join(os.tmpdir(), 'pulseiq-agent-health');

function markDelivered(file = defaultFile()) {
    try {
        fs.writeFileSync(file, String(Date.now()));
    } catch {
        // A health file that cannot be written must not stop delivery.
    }
}

function isHealthy({
    file = defaultFile(),
    now = Date.now(),
    intervalMs = Number(process.env.INTERVAL_MS) || 5000
} = {}) {
    try {
        const last = Number(fs.readFileSync(file, 'utf8'));

        return now - last <= Math.max(60000, intervalMs * 6);
    } catch {
        return false;
    }
}

module.exports = { markDelivered, isHealthy };
