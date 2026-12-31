const db = require('../../config/db');
const {
    blockedMonitorUrlReason,
    validateMonitorTcpTarget
} = require('../../services/urlSecurity.service');
const { presentMonitor, restoreHeaders } = require('../../utils/monitorSecrets');
const { validateDnsTarget } = require('../../services/dnsCheck.service');
const { DNS_EXPECTED_VALUES_ERROR, EXPECTED_KEYWORD_ERROR, EXPECTED_STATUS_CODES_ERROR, FAILURE_THRESHOLD_ERROR, HEARTBEAT_GRACE_ERROR, HTTP_SETTINGS_ERROR, MAX_RESPONSE_TIME_ERROR, RENOTIFY_ERROR, SLO_TARGET_ERROR, SLO_WINDOW_ERROR, normalizeTags, validateDnsExpectedValues, validateExpectedKeyword, validateExpectedStatusCodes, validateFailureThreshold, validateHeartbeatGraceSeconds, validateHttpBody, validateHttpHeaders, validateHttpMethod, validateInterval, validateMaxResponseTime, validateMonitorId, validateName, validateRenotify, validateSloTargetPercent, validateSloWindowDays, validateTcpTimeout, validateTimeout, validateUrl } = require('./validation');

const updateMonitor = async (req, res) => {
    const { id } = req.params;
    if (!validateMonitorId(id)) {
        return res.status(400).json({ message: 'Invalid monitor ID' });
    }

    try {
        const body = req.body || {};
        const allowed = [
            'name', 'url', 'tcp_host', 'tcp_port',
            'dns_hostname', 'dns_record_type', 'dns_expected_values', 'tags',
            'interval_seconds', 'renotify_minutes', 'failure_threshold',
            'method', 'headers', 'body', 'timeout_ms',
            'expected_status_codes', 'expected_keyword', 'max_response_time_ms',
            'heartbeat_grace_seconds', 'slo_target_percent', 'slo_window_days'
        ];
        const keys = Object.keys(body);

        if (!keys.length || keys.some(key => !allowed.includes(key))) {
            return res.status(400).json({
                message: 'Provide supported monitor fields'
            });
        }

        const current = await db.query(
            'SELECT * FROM monitors WHERE id = $1 AND user_id = $2',
            [Number(id), req.user.id]
        );

        if (!current.rows.length) {
            return res.status(404).json({ message: 'Monitor not found' });
        }

        const monitor = current.rows[0];
        const type = monitor.monitor_type || 'HTTP';

        const sloTargetPercent = Object.hasOwn(body, 'slo_target_percent')
            ? body.slo_target_percent
            : Number(monitor.slo_target_percent ?? 99.9);

        const sloWindowDays = Object.hasOwn(body, 'slo_window_days')
            ? body.slo_window_days
            : Number(monitor.slo_window_days ?? 30);

        if (!validateSloTargetPercent(sloTargetPercent)) {
            return res.status(400).json({ message: SLO_TARGET_ERROR });
        }

        if (!validateSloWindowDays(sloWindowDays)) {
            return res.status(400).json({ message: SLO_WINDOW_ERROR });
        }

        if (
            type !== 'HEARTBEAT' &&
            Object.hasOwn(body, 'heartbeat_grace_seconds')
        ) {
            return res.status(400).json({
                message: 'heartbeat_grace_seconds is only supported for HEARTBEAT monitors'
            });
        }

        const heartbeatGraceSeconds = Object.hasOwn(body, 'heartbeat_grace_seconds')
            ? body.heartbeat_grace_seconds
            : (monitor.heartbeat_grace_seconds ?? 60);

        if (
            type === 'HEARTBEAT' &&
            !validateHeartbeatGraceSeconds(heartbeatGraceSeconds)
        ) {
            return res.status(400).json({ message: HEARTBEAT_GRACE_ERROR });
        }

        if (
            type === 'HEARTBEAT' &&
            ['url', 'tcp_host', 'tcp_port', 'dns_hostname', 'dns_record_type', 'dns_expected_values']
                .some(key => Object.hasOwn(body, key))
        ) {
            return res.status(400).json({
                message: 'Heartbeat monitors do not support URL, TCP, or DNS target fields'
            });
        }

        const hasTcpFields =
            Object.hasOwn(body, 'tcp_host') ||
            Object.hasOwn(body, 'tcp_port');
        const hasDnsFields =
            Object.hasOwn(body, 'dns_hostname') ||
            Object.hasOwn(body, 'dns_record_type') ||
            Object.hasOwn(body, 'dns_expected_values');

        const hasHttpOnlySettings = [
            'method', 'headers', 'body',
            'expected_status_codes', 'expected_keyword', 'max_response_time_ms'
        ].some(key => Object.hasOwn(body, key));

        if (type !== 'HTTP' && hasHttpOnlySettings) {
            return res.status(400).json({
                message: HTTP_SETTINGS_ERROR
            });
        }

        if (!['HTTP', 'TCP'].includes(type) && Object.hasOwn(body, 'timeout_ms')) {
            return res.status(400).json({
                message: HTTP_SETTINGS_ERROR
            });
        }

        if (type === 'HTTP' && (hasTcpFields || hasDnsFields)) {
            return res.status(400).json({
                message: 'TCP and DNS fields cannot be changed on an HTTP monitor'
            });
        }

        if (type === 'TCP' && Object.hasOwn(body, 'url')) {
            return res.status(400).json({
                message: 'The URL cannot be changed on a TCP monitor; update tcp_host and tcp_port instead'
            });
        }

        if (type === 'TCP' && hasDnsFields) {
            return res.status(400).json({
                message: 'DNS fields cannot be changed on a TCP monitor'
            });
        }

        if (type === 'DNS' && (Object.hasOwn(body, 'url') || hasTcpFields)) {
            return res.status(400).json({
                message: 'Update dns_hostname and dns_record_type on a DNS monitor; URL and TCP fields are not supported'
            });
        }

        const name = Object.hasOwn(body, 'name') ? body.name : monitor.name;
        const interval = Object.hasOwn(body, 'interval_seconds')
            ? body.interval_seconds : monitor.interval_seconds;
        const renotify = Object.hasOwn(body, 'renotify_minutes')
            ? body.renotify_minutes : monitor.renotify_minutes;
        const failureThreshold = Object.hasOwn(body, 'failure_threshold')
            ? body.failure_threshold : monitor.failure_threshold;

        const method = Object.hasOwn(body, 'method')
            ? body.method : (monitor.method || 'GET');
        let headers = Object.hasOwn(body, 'headers')
            ? body.headers : (monitor.headers || {});
        const requestBody = Object.hasOwn(body, 'body')
            ? body.body : (monitor.body ?? null);
        const timeoutMs = Object.hasOwn(body, 'timeout_ms')
            ? body.timeout_ms : (monitor.timeout_ms ?? 10000);

        if (type === 'TCP' && !validateTcpTimeout(timeoutMs)) {
            return res.status(400).json({
                message: 'timeout_ms must be an integer between 1000 and 30000 for TCP monitors'
            });
        }
        const expectedStatusCodes = Object.hasOwn(body, 'expected_status_codes')
            ? body.expected_status_codes : (monitor.expected_status_codes ?? null);
        const expectedKeyword = Object.hasOwn(body, 'expected_keyword')
            ? body.expected_keyword : (monitor.expected_keyword ?? null);
        const maxResponseTimeMs = Object.hasOwn(body, 'max_response_time_ms')
            ? body.max_response_time_ms : (monitor.max_response_time_ms ?? null);

        if (type === 'HTTP') {
            if (!validateHttpMethod(method)) {
                return res.status(400).json({
                    message: 'method must be a supported HTTP method'
                });
            }

            if (!validateHttpHeaders(headers)) {
                return res.status(400).json({
                    message: 'headers must be an object with valid string header names and values'
                });
            }

            if (!validateHttpBody(requestBody)) {
                return res.status(400).json({
                    message: 'body must be a string or null and cannot exceed 1 MB'
                });
            }

            if (!validateTimeout(timeoutMs)) {
                return res.status(400).json({
                    message: 'timeout_ms must be an integer between 1 and 30000'
                });
            }
            if (!validateExpectedStatusCodes(expectedStatusCodes)) {
                return res.status(400).json({ message: EXPECTED_STATUS_CODES_ERROR });
            }
            if (!validateExpectedKeyword(expectedKeyword)) {
                return res.status(400).json({ message: EXPECTED_KEYWORD_ERROR });
            }
            if (!validateMaxResponseTime(maxResponseTimeMs)) {
                return res.status(400).json({ message: MAX_RESPONSE_TIME_ERROR });
            }
        }

        const nameError = validateName(name);
        if (nameError) {
            return res.status(400).json({ message: nameError });
        }

        if (!validateInterval(interval)) {
            return res.status(400).json({
                message: 'interval_seconds must be an integer between 30 and 3600'
            });
        }

        if (!validateRenotify(renotify)) {
            return res.status(400).json({ message: RENOTIFY_ERROR });
        }

        if (!validateFailureThreshold(failureThreshold)) {
            return res.status(400).json({ message: FAILURE_THRESHOLD_ERROR });
        }

        let url;
        let tcpHost = null;
        let tcpPort = null;
        let dnsHostname = null;
        let dnsRecordType = 'A';
        let dnsExpectedValues = [];

        if (type === 'TCP') {
            const requestedHost = Object.hasOwn(body, 'tcp_host')
                ? body.tcp_host : monitor.tcp_host;
            const requestedPort = Object.hasOwn(body, 'tcp_port')
                ? body.tcp_port : monitor.tcp_port;

            let target;
            try {
                target = await validateMonitorTcpTarget(requestedHost, requestedPort);
            } catch (error) {
                return res.status(400).json({
                    message: error.message || 'Invalid TCP target'
                });
            }

            tcpHost = target.hostname;
            tcpPort = target.port;

            const displayHost = tcpHost.includes(':')
                ? `[${tcpHost}]`
                : tcpHost;

            url = `tcp://${displayHost}:${tcpPort}`;
        } else if (type === 'DNS') {
            const requestedHost = Object.hasOwn(body, 'dns_hostname')
                ? body.dns_hostname : monitor.dns_hostname;
            const requestedRecordType = Object.hasOwn(body, 'dns_record_type')
                ? body.dns_record_type : (monitor.dns_record_type || 'A');

            let target;
            try {
                target = validateDnsTarget(requestedHost, requestedRecordType);
            } catch (error) {
                return res.status(400).json({
                    message: error.message || 'Invalid DNS target'
                });
            }

            dnsHostname = target.hostname;
            dnsRecordType = target.recordType;

            dnsExpectedValues = Object.hasOwn(body, 'dns_expected_values')
                ? body.dns_expected_values
                : (monitor.dns_expected_values || []);

            if (!validateDnsExpectedValues(dnsRecordType, dnsExpectedValues)) {
                return res.status(400).json({
                    message: DNS_EXPECTED_VALUES_ERROR
                });
            }

            dnsExpectedValues = dnsExpectedValues.map(value => value.trim());
            url = `dns://${dnsHostname}/${dnsRecordType}`;
        } else if (type === 'HEARTBEAT') {
            url = monitor.url;
        } else {
            url = Object.hasOwn(body, 'url') ? body.url : monitor.url;
            const urlError = validateUrl(url);
            if (urlError) {
                return res.status(400).json({ message: urlError });
            }
            url = url.trim();

            // Only a changed URL, so older monitors can still be edited.
            if (url !== monitor.url) {
                const blocked = await blockedMonitorUrlReason(url);
                if (blocked) return res.status(400).json({ message: blocked });
            }
        }

        if (type === 'HTTP') {
            const restored = restoreHeaders(headers, monitor.headers, monitor.url, url);
            if (restored.error) return res.status(400).json({ message: restored.error });
            headers = restored.headers;
        }

        let tags = monitor.tags || [];
        if (Object.hasOwn(body, 'tags')) {
            try {
                tags = normalizeTags(body.tags);
            } catch (error) {
                return res.status(400).json({ message: error.message });
            }
        }


        const result = await db.query(
            `UPDATE monitors
             SET name = $1, url = $2, tags = $3, interval_seconds = $4,
                 renotify_minutes = $5, failure_threshold = $6,
                 tcp_host = $7, tcp_port = $8,
                 dns_hostname = $9, dns_record_type = $10,
                 method = $11, headers = $12, body = $13, timeout_ms = $14,
                 expected_status_codes = $15::jsonb,
                 expected_keyword = $16, max_response_time_ms = $17,
                 heartbeat_grace_seconds = $18,
                 dns_expected_values = $19,
                  slo_target_percent = $20,
                  slo_window_days = $21
             WHERE id = $22 AND user_id = $23
             RETURNING *`,
            [
                name.trim(),
                url,
                tags,
                interval,
                renotify,
                failureThreshold,
                tcpHost,
                tcpPort,
                dnsHostname,
                dnsRecordType,
                type === 'HTTP' ? method.trim().toUpperCase() : 'GET',
                type === 'HTTP' ? headers : {},
                type === 'HTTP' ? requestBody : null,
                ['HTTP', 'TCP'].includes(type) ? timeoutMs : 10000,
                type === 'HTTP' && expectedStatusCodes !== null
                    ? JSON.stringify(expectedStatusCodes) : null,
                type === 'HTTP' && expectedKeyword !== null
                    ? expectedKeyword.trim() : null,
                type === 'HTTP' ? maxResponseTimeMs : null,
                type === 'HEARTBEAT' ? heartbeatGraceSeconds : 60,
                dnsExpectedValues,
                sloTargetPercent,
                sloWindowDays,
                Number(id),
                req.user.id
            ]
        );


        return res.json(presentMonitor(result.rows[0], req.actor?.role));
    } catch (error) {
        console.error('Update monitor failed:', error);
        return res.status(500).json({
            message: 'Failed to update monitor'
        });
    }
};

const deleteMonitor = async (req, res) => {
    const { id } = req.params;
    if (!validateMonitorId(id)) return res.status(400).json({ message: 'Invalid monitor ID' });

    try {
        const result = await db.query(
            'DELETE FROM monitors WHERE id = $1 AND user_id = $2 RETURNING id',
            [Number(id), req.user.id]
        );
        if (!result.rows.length) return res.status(404).json({ message: 'Monitor not found' });
        return res.json({ message: 'Monitor deleted' });
    } catch (error) {
        console.error('Delete monitor failed:', error);
        return res.status(500).json({ message: 'Failed to delete monitor' });
    }
};

const setMonitorActive = async (req, res, isActive) => {
    const { id } = req.params;
    if (!validateMonitorId(id)) return res.status(400).json({ message: 'Invalid monitor ID' });

    try {
        const result = await db.query(
            `UPDATE monitors SET is_active = $1
             WHERE id = $2 AND user_id = $3 RETURNING *`,
            [isActive, Number(id), req.user.id]
        );
        if (!result.rows.length) return res.status(404).json({ message: 'Monitor not found' });
        return res.json(presentMonitor(result.rows[0], req.actor?.role));
    } catch (error) {
        console.error('Change monitor state failed:', error);
        return res.status(500).json({ message: 'Failed to change monitor state' });
    }
};

const pauseMonitor = (req, res) => setMonitorActive(req, res, false);

const resumeMonitor = (req, res) => setMonitorActive(req, res, true);

module.exports = {
    updateMonitor,
    deleteMonitor,
    pauseMonitor,
    resumeMonitor
};
