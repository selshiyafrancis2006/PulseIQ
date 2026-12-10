const COLUMNS = [
    ['id', a => a.id],
    ['triggered_at', a => a.timestamp],
    ['resolved_at', a => a.resolved_at],
    ['status', a => a.status],
    ['severity', a => a.severity],
    ['kind', a => a.kind],
    ['host', a => a.host_name],
    ['metric', a => a.metric_name],
    ['value', a => a.current_value],
    ['threshold', a => a.threshold_value],
    ['rule_id', a => a.rule_id],
    ['service', a => a.service_name],
    ['route', a => a.route],
    ['process', a => a.process_name],
    ['pid', a => a.process_pid],
    ['acknowledged_at', a => a.acknowledged_at],
    ['acknowledged_by', a => a.acknowledged_by_email],
    ['note', a => a.ack_note]
];

function csvCell(value) {
    if (value === null || value === undefined) return '';

    let text = value instanceof Date ? value.toISOString() : String(value);

    // A spreadsheet would run text starting like this as a formula.
    if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) {
        text = `'${text}`;
    }

    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function alertsToCsv(alerts) {
    const header = COLUMNS.map(([name]) => name).join(',');
    const rows = alerts.map(alert =>
        COLUMNS.map(([, read]) => csvCell(read(alert))).join(','));

    return [header, ...rows].join('\r\n') + '\r\n';
}

module.exports = { alertsToCsv, csvCell };
