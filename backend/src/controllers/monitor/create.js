const db = require('../../config/db');
const { getMaxMonitorsPerUser } = require('../../config/limits');
const {
    blockedMonitorUrlReason,
    validateMonitorTcpTarget
} = require('../../services/urlSecurity.service');
const { validateDnsTarget } = require('../../services/dnsCheck.service');
const { DNS_EXPECTED_VALUES_ERROR, EXPECTED_KEYWORD_ERROR, EXPECTED_STATUS_CODES_ERROR, FAILURE_THRESHOLD_ERROR, HEARTBEAT_GRACE_ERROR, HTTP_SETTINGS_ERROR, MAX_RESPONSE_TIME_ERROR, RENOTIFY_ERROR, SLO_TARGET_ERROR, SLO_WINDOW_ERROR, normalizeTags, validateDnsExpectedValues, validateExpectedKeyword, validateExpectedStatusCodes, validateFailureThreshold, validateHeartbeatGraceSeconds, validateHttpBody, validateHttpHeaders, validateHttpMethod, validateInterval, validateMaxResponseTime, validateName, validateRenotify, validateSloTargetPercent, validateSloWindowDays, validateTcpTimeout, validateTimeout, validateUrl } = require('./validation');

const { presentMonitor } = require('../../utils/monitorSecrets');

const createMonitor = async (req, res) => {
    try {
        const body = req.body || {};

        const {
            name,
            url,
            monitor_type = 'HTTP',
            tcp_host,
            tcp_port,
            dns_hostname,
            dns_record_type = 'A',
            dns_expected_values = [],
            tags,
            interval_seconds = 30,
            renotify_minutes = 60,
            failure_threshold = 3,
            method = 'GET',
            headers = {},
            body: requestBody = null,
            timeout_ms = 10000,
            expected_status_codes = null,
            expected_keyword = null,
            max_response_time_ms = null,
            heartbeat_grace_seconds = 60,
            slo_target_percent = 99.9,
            slo_window_days = 30
        } = body;


        const nameError = validateName(name);
        if (nameError) return res.status(400).json({ message: nameError });

        if (!['HTTP', 'TCP', 'DNS', 'HEARTBEAT'].includes(monitor_type)) {
            return res.status(400).json({
                message: 'monitor_type must be HTTP, TCP, DNS, or HEARTBEAT'
            });
        }

        if (!validateInterval(interval_seconds)) {
            return res.status(400).json({
                message: 'interval_seconds must be an integer between 30 and 3600'
            });
        }

        if (!validateRenotify(renotify_minutes)) {
            return res.status(400).json({ message: RENOTIFY_ERROR });
        }

        if (!validateFailureThreshold(failure_threshold)) {
            return res.status(400).json({ message: FAILURE_THRESHOLD_ERROR });
        }

        if (!validateSloTargetPercent(slo_target_percent)) {
            return res.status(400).json({ message: SLO_TARGET_ERROR });
        }

        if (!validateSloWindowDays(slo_window_days)) {
            return res.status(400).json({ message: SLO_WINDOW_ERROR });
        }

        if (
            monitor_type === 'HEARTBEAT' &&
            !validateHeartbeatGraceSeconds(heartbeat_grace_seconds)
        ) {
            return res.status(400).json({ message: HEARTBEAT_GRACE_ERROR });
        }

        if (
            monitor_type !== 'HEARTBEAT' &&
            Object.hasOwn(body, 'heartbeat_grace_seconds')
        ) {
            return res.status(400).json({
                message: 'heartbeat_grace_seconds is only supported for HEARTBEAT monitors'
            });
        }

        if (monitor_type !== 'DNS' && Object.hasOwn(body, 'dns_expected_values')) {
            return res.status(400).json({
                message: 'dns_expected_values is only supported for DNS monitors'
            });
        }

        const hasHttpOnlySettings = [
            'method', 'headers', 'body',
            'expected_status_codes', 'expected_keyword', 'max_response_time_ms'
        ].some(key => Object.hasOwn(body, key));

        if (monitor_type !== 'HTTP' && hasHttpOnlySettings) {
            return res.status(400).json({
                message: HTTP_SETTINGS_ERROR
            });
        }

        if (!['HTTP', 'TCP'].includes(monitor_type) && Object.hasOwn(body, 'timeout_ms')) {
            return res.status(400).json({
                message: HTTP_SETTINGS_ERROR
            });
        }

        if (monitor_type === 'TCP' && !validateTcpTimeout(timeout_ms)) {
            return res.status(400).json({
                message: 'timeout_ms must be an integer between 1000 and 30000 for TCP monitors'
            });
        }

        if (monitor_type === 'HTTP') {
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

            if (!validateTimeout(timeout_ms)) {
                return res.status(400).json({
                    message: 'timeout_ms must be an integer between 1 and 30000'
                });
            }

            if (!validateExpectedStatusCodes(expected_status_codes)) {
                return res.status(400).json({ message: EXPECTED_STATUS_CODES_ERROR });
            }
            if (!validateExpectedKeyword(expected_keyword)) {
                return res.status(400).json({ message: EXPECTED_KEYWORD_ERROR });
            }
            if (!validateMaxResponseTime(max_response_time_ms)) {
                return res.status(400).json({ message: MAX_RESPONSE_TIME_ERROR });
            }
        }


        let storedUrl;
        let storedTcpHost = null;
        let storedTcpPort = null;
        let storedDnsHost = null;
        let storedDnsRecordType = 'A';

        if (monitor_type === 'HTTP') {
            const urlError = validateUrl(url);
            if (urlError) return res.status(400).json({ message: urlError });
            storedUrl = url.trim();

            const blocked = await blockedMonitorUrlReason(storedUrl);
            if (blocked) return res.status(400).json({ message: blocked });
        } else if (monitor_type === 'TCP') {
            let target;
            try {
                target = await validateMonitorTcpTarget(tcp_host, tcp_port);
            } catch (error) {
                return res.status(400).json({
                    message: error.message || 'Invalid TCP target'
                });
            }

            storedTcpHost = target.hostname;
            storedTcpPort = target.port;

            const displayHost = storedTcpHost.includes(':')
                ? `[${storedTcpHost}]`
                : storedTcpHost;

            // url is NOT NULL for legacy schema compatibility.
            // TCP checks use tcp_host/tcp_port, never this display value.
            storedUrl = `tcp://${displayHost}:${storedTcpPort}`;
        } else if (monitor_type === 'DNS') {
            let target;
            try {
                target = validateDnsTarget(dns_hostname, dns_record_type);
            } catch (error) {
                return res.status(400).json({
                    message: error.message || 'Invalid DNS target'
                });
            }

            storedDnsHost = target.hostname;
            storedDnsRecordType = target.recordType;

            if (!validateDnsExpectedValues(storedDnsRecordType, dns_expected_values)) {
                return res.status(400).json({
                    message: DNS_EXPECTED_VALUES_ERROR
                });
            }

            // url is NOT NULL for legacy schema compatibility.
            // DNS checks use dns_hostname/dns_record_type, never this display value.
            storedUrl = `dns://${storedDnsHost}/${storedDnsRecordType}`;
        } else {
            storedUrl = 'heartbeat://check-in';
        }
        let normalizedTags;
        try {
            normalizedTags = normalizeTags(tags);
        } catch (error) {
            return res.status(400).json({ message: error.message });
        }

        const heartbeatToken = monitor_type === 'HEARTBEAT'
            ? require('crypto').randomBytes(32).toString('hex')
            : null;
        const heartbeatTokenHash = heartbeatToken
            ? require('crypto').createHash('sha256')
                .update(heartbeatToken).digest('hex')
            : null;

        // The limit check and the insert share one transaction, guarded by a
        // per-user advisory lock, so parallel requests cannot exceed the cap.
        const maxMonitors = getMaxMonitorsPerUser();
        const client = await db.connect();

        try {
            await client.query('BEGIN');
            await client.query(
                'SELECT pg_advisory_xact_lock(7001, $1::int)',
                [req.user.id]
            );

            const existing = await client.query(
                'SELECT COUNT(*)::int AS total FROM monitors WHERE user_id = $1',
                [req.user.id]
            );

            if (existing.rows[0].total >= maxMonitors) {
                await client.query('ROLLBACK');
                return res.status(403).json({
                    message:
                        `Monitor limit reached (${maxMonitors}). ` +
                        'Delete a monitor you no longer need to add another.'
                });
            }

            const result = await client.query(
                `INSERT INTO monitors
    (name, url, user_id, tags, interval_seconds,
     renotify_minutes, failure_threshold, monitor_type,
     tcp_host, tcp_port, dns_hostname, dns_record_type,
     method, headers, body, timeout_ms,
     expected_status_codes, expected_keyword, max_response_time_ms,
     heartbeat_grace_seconds, dns_expected_values,
     slo_target_percent, slo_window_days)
 VALUES ($1, $2, $3, $4, $5, $6, $7, $8,
         $9, $10, $11, $12, $13, $14, $15, $16,
         $17::jsonb, $18, $19, $20, $21, $22, $23)
 RETURNING *`,
                [
                    name.trim(),
                    storedUrl,
                    req.user.id,
                    normalizedTags,
                    interval_seconds,
                    renotify_minutes,
                    failure_threshold,
                    monitor_type,
                    storedTcpHost,
                    storedTcpPort,
                    storedDnsHost,
                    storedDnsRecordType,
                    monitor_type === 'HTTP' ? method.trim().toUpperCase() : 'GET',
                    monitor_type === 'HTTP' ? headers : {},
                    monitor_type === 'HTTP' ? requestBody : null,
                    ['HTTP', 'TCP'].includes(monitor_type) ? timeout_ms : 10000,
                    monitor_type === 'HTTP' && expected_status_codes !== null
                        ? JSON.stringify(expected_status_codes) : null,
                    monitor_type === 'HTTP' && expected_keyword !== null
                        ? expected_keyword.trim() : null,
                    monitor_type === 'HTTP' ? max_response_time_ms : null,
                    monitor_type === 'HEARTBEAT' ? heartbeat_grace_seconds : 60,
                    monitor_type === 'DNS' ? dns_expected_values.map(value => value.trim()) : [],
                    slo_target_percent,
                    slo_window_days
                ]
            );

            if (heartbeatTokenHash) {
                await client.query(
                    `INSERT INTO heartbeat_monitor_secrets
                        (monitor_id, token_hash)
                     VALUES ($1, $2)`,
                    [result.rows[0].id, heartbeatTokenHash]
                );
            }

            await client.query('COMMIT');

            return res.status(201).json({
                ...presentMonitor(result.rows[0], req.actor?.role),
                ...(heartbeatToken ? { heartbeat_token: heartbeatToken } : {})
            });
        } catch (insertError) {
            try {
                await client.query('ROLLBACK');
            } catch (rollbackError) {
                console.error('Rollback failed:', rollbackError);
            }
            throw insertError;
        } finally {
            client.release();
        }
    } catch (error) {
        console.error(error);
        return res.status(500).json({
            message: 'Failed to create monitor'
        });
    }
};

module.exports = {
    createMonitor
};
