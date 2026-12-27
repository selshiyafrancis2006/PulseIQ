const { csvCell } = require('./alertCsv');

const COLUMNS = [
    'created_at', 'level', 'host', 'service', 'source', 'message', 'method',
    'endpoint', 'status_code', 'response_time_ms', 'ip_address', 'trace_id',
    'attributes'
];

function logsToCsv(logs) {
    const rows = logs.map(log => COLUMNS.map(name => csvCell(
        name === 'attributes' && log[name] ? JSON.stringify(log[name]) : log[name]
    )).join(','));

    return [COLUMNS.join(','), ...rows].join('\r\n') + '\r\n';
}

module.exports = { logsToCsv };
