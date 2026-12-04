const axios = require('axios');
const http = require('node:http');
const https = require('node:https');
const tls = require('node:tls');
const net = require('node:net');
const { validateMonitorHttpUrl } = require('./urlSecurity.service');

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 1_000_000;
const MAX_REDIRECTS = 3;

// Headers that carry credentials. They must never follow a redirect to
// a different origin (scheme, host or port).
const SENSITIVE_HEADER_PATTERN =
    /^(authorization|proxy-authorization|cookie|x-api-key)$|api[-_]?key|token|secret|password|passwd|credential|session/i;

// Headers that describe a request body. They are removed whenever the
// body is dropped (for example when a redirect switches the method to GET).
const BODY_HEADER_NAMES = new Set([
    'content-type',
    'content-length',
    'content-encoding',
    'content-language',
    'content-location',
    'transfer-encoding'
]);

function omitHeaders(headers, shouldOmit) {
    return Object.fromEntries(
        Object.entries(headers || {}).filter(([name]) => !shouldOmit(name))
    );
}

function createTimeoutError(timeoutMs) {
    const error = new Error(`Request timed out after ${timeoutMs} ms`);
    error.code = 'ETIMEDOUT';
    return error;
}

function createPinnedAgent(url, validatedAddress, timings, tlsOptions = {}) {

    const lookup = (hostname, options, callback) => {
        if (typeof options === 'function') {
            callback = options;
            options = {};
        }

        // Match the asynchronous behavior of dns.lookup().
        // This prevents TLS setup from racing with an immediate
        // connection failure.
        process.nextTick(() => {
            if (hostname.toLowerCase() !== url.hostname.toLowerCase()) {
                callback(new Error('Unexpected hostname during connection'));
                return;
            }

            const result = {
                address: validatedAddress,
                family: require('node:net').isIP(validatedAddress)
            };

            if (options && options.all) {
                callback(null, [result]);
            } else {
                callback(null, result.address, result.family);
            }
        });
    };

    const Agent = url.protocol === 'https:' ? https.Agent : http.Agent;

const agent = new Agent({
    keepAlive: false,
    lookup,
    ...(url.protocol === 'https:' && tlsOptions.ca
        ? { ca: tlsOptions.ca }
        : {})
});

    const originalAddRequest = agent.addRequest;

    agent.addRequest = function (request, options) {
        const requestStartedAt = process.hrtime.bigint();

        request.once('socket', (socket) => {
            const socketAssignedAt = process.hrtime.bigint();
            let connectedAt = null;

            socket.once('connect', () => {
                connectedAt = process.hrtime.bigint();

                timings.connectTimeMs =
                    Number(connectedAt - socketAssignedAt) / 1e6;
            });

            if (url.protocol === 'https:') {
                socket.once('secureConnect', () => {
                    const tlsCompletedAt = process.hrtime.bigint();

                    timings.tlsTimeMs = connectedAt === null
                        ? null
                        : Number(tlsCompletedAt - connectedAt) / 1e6;

                    // Capture expiry only after the normal, verified TLS
                    // handshake succeeds. Never disable certificate checks.
                    const certificate = socket.getPeerCertificate();

                    if (certificate?.valid_to) {
                        const expiryMs = Date.parse(certificate.valid_to);

                        if (Number.isFinite(expiryMs)) {
                            timings.certificateExpiresAt =
                                new Date(expiryMs).toISOString();

                            timings.certificateDaysRemaining = Math.floor(
                                (expiryMs - Date.now()) / 86_400_000
                            );
                        }
                    }
                });
            }

            request.once('response', (response) => {
                timings.ttfbTimeMs =
                    Number(
                        process.hrtime.bigint() - requestStartedAt
                    ) / 1e6;

                const downloadStartedAt = process.hrtime.bigint();

                response.once('end', () => {
                    timings.downloadTimeMs =
                        Number(
                            process.hrtime.bigint() - downloadStartedAt
                        ) / 1e6;
                });
            });
        });

        return originalAddRequest.call(this, request, options);
    };

    return agent;
}

function inspectPeerCertificate(url, validatedAddress, timeoutMs) {
    return new Promise((resolve) => {
        let socket;
        let settled = false;

        const finish = (metadata = null) => {
            if (settled) return;
            settled = true;
            if (socket) socket.destroy();
            resolve(metadata);
        };

        try {
            const port = Number(url.port || 443);
            const servername = net.isIP(url.hostname)
                ? undefined
                : url.hostname;

            // Certificate inspection only: no HTTP request or payload.
            // The actual Axios request still enforces normal TLS verification.
            socket = tls.connect({
                host: validatedAddress,
                port,
                ...(servername ? { servername } : {}),
                rejectUnauthorized: false
            });

            socket.setTimeout(Math.min(timeoutMs, 3000), () => finish());

            socket.once('secureConnect', () => {
                try {
                    const certificate = socket.getPeerCertificate();
                    if (!certificate?.valid_to) {
                        finish();
                        return;
                    }

                    const expiryMs = Date.parse(certificate.valid_to);
                    if (!Number.isFinite(expiryMs)) {
                        finish();
                        return;
                    }

                    finish({
                        certificateExpiresAt: new Date(expiryMs).toISOString(),
                        certificateDaysRemaining: Math.floor(
                            (expiryMs - Date.now()) / 86_400_000
                        )
                    });
                } catch {
                    finish();
                }
            });

            socket.once('error', () => finish());
        } catch {
            finish();
        }
    });
}
async function performCheck(monitor, options, limit) {
    const validateUrl =
        options.validateUrl || validateMonitorHttpUrl;

    const startedAt = Date.now();
    const { timeoutMs, signal } = limit;

    let currentUrl;

    try {
        currentUrl = new URL(monitor.url);
    } catch {
        throw new Error('Invalid monitor URL');
    }

    // DNS can legitimately take 0 ms for an IP-literal URL.
    // Other timings remain null until actually measured.
    const totalTimings = {
        dnsTimeMs: 0,
        connectTimeMs: null,
        tlsTimeMs: null,
        certificateExpiresAt: null,
        certificateDaysRemaining: null,
        ttfbTimeMs: null,
        downloadTimeMs: null
    };

    // Request state that can change across redirects.
    let currentMethod = monitor.method || 'GET';
    let currentHeaders = { ...(monitor.headers || {}) };
    let currentBody = monitor.body ?? undefined;

    for (let redirectCount = 0; ; redirectCount += 1) {
        // Resolve and validate every destination, including redirects.
        const validated = await validateUrl(currentUrl.href);
        const validatedAddress = validated.addresses[0].address;

        const timings = {
            dnsTimeMs: validated.dnsTimeMs ?? 0,
            connectTimeMs: null,
            tlsTimeMs: null,
            certificateExpiresAt: null,
            certificateDaysRemaining: null,
            ttfbTimeMs: null,
            downloadTimeMs: null
        };

        totalTimings.dnsTimeMs += timings.dnsTimeMs;

const agent = createPinnedAgent(
    currentUrl,
    validatedAddress,
    timings,
    options.tlsCa ? { ca: options.tlsCa } : {}
);

        let response;

        try {
            response = await axios.request({
                url: currentUrl.href,
                method: currentMethod,
                headers: currentHeaders,
                data: currentBody,
                timeout: timeoutMs,
                // Total deadline across DNS, every redirect hop and the
                // response download (axios `timeout` alone is per hop).
                signal,
                maxRedirects: 0,
                maxContentLength: MAX_RESPONSE_BYTES,
                maxBodyLength: MAX_RESPONSE_BYTES,
                responseType: 'text',
                validateStatus: () => true,
                httpAgent: currentUrl.protocol === 'http:'
                    ? agent
                    : undefined,
                httpsAgent: currentUrl.protocol === 'https:'
                    ? agent
                    : undefined,
                proxy: false,
                transitional: {
                    clarifyTimeoutError: true
                }
            });
        } catch (error) {
            const tlsErrorCode = error?.code || error?.cause?.code;
            const certificateVerificationErrors = new Set([
                'DEPTH_ZERO_SELF_SIGNED_CERT',
                'SELF_SIGNED_CERT_IN_CHAIN',
                'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
                'UNABLE_TO_GET_ISSUER_CERT',
                'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
                'CERT_HAS_EXPIRED',
                'CERT_NOT_YET_VALID',
                'CERT_UNTRUSTED',
                'ERR_TLS_CERT_ALTNAME_INVALID'
            ]);

            if (
                currentUrl.protocol === 'https:' &&
                certificateVerificationErrors.has(tlsErrorCode)
            ) {
                const certificateMetadata = await inspectPeerCertificate(
                    currentUrl,
                    validatedAddress,
                    timeoutMs
                );

                if (certificateMetadata && error && typeof error === 'object') {
                    Object.assign(error, certificateMetadata);
                }
            }

            throw error;
        } finally {
            agent.destroy();

            if (timings.certificateExpiresAt !== null) {
                totalTimings.certificateExpiresAt =
                    timings.certificateExpiresAt;
                totalTimings.certificateDaysRemaining =
                    timings.certificateDaysRemaining;
            }

            for (const key of [
                'connectTimeMs',
                'tlsTimeMs',
                'ttfbTimeMs',
                'downloadTimeMs'
            ]) {
                if (timings[key] !== null) {
                    totalTimings[key] =
                        (totalTimings[key] ?? 0) + timings[key];
                }
            }
        }

        const statusCode = response.status;
        const isRedirect = [301, 302, 303, 307, 308].includes(statusCode);
        const location = response.headers.location;

        if (isRedirect && location) {
            if (redirectCount >= MAX_REDIRECTS) {
                throw new Error(
                    `Too many redirects (maximum ${MAX_REDIRECTS})`
                );
            }

            let nextUrl;

            try {
                nextUrl = new URL(location, currentUrl);
            } catch {
                throw new Error('Invalid redirect URL');
            }

            if (
                !['http:', 'https:'].includes(nextUrl.protocol) ||
                nextUrl.username ||
                nextUrl.password
            ) {
                throw new Error(
                    'Redirect target uses a disallowed URL'
                );
            }

            const crossOrigin = nextUrl.origin !== currentUrl.origin;
            const method = String(currentMethod).toUpperCase();

            // 303 always becomes GET (except HEAD); 301/302 turn POST into
            // GET, as browsers do. 307/308 keep the method and body.
            const switchesToGet = statusCode === 303
                ? method !== 'HEAD'
                : (statusCode === 301 || statusCode === 302) &&
                    method === 'POST';

            if (switchesToGet) {
                currentMethod = 'GET';
                currentBody = undefined;
                currentHeaders = omitHeaders(
                    currentHeaders,
                    name => BODY_HEADER_NAMES.has(name.toLowerCase())
                );
            } else if (crossOrigin && currentBody !== undefined) {
                // Never send a request body to a different origin.
                throw new Error(
                    'Redirect would send the request body to another origin'
                );
            }

            if (crossOrigin) {
                currentHeaders = omitHeaders(
                    currentHeaders,
                    name => SENSITIVE_HEADER_PATTERN.test(name)
                );
            }

            currentUrl = nextUrl;

            // Keep certificate metadata tied to the final redirect destination.
            totalTimings.certificateExpiresAt = null;
            totalTimings.certificateDaysRemaining = null;

            continue;
        }

        return {
            statusCode,
            responseTimeMs: Date.now() - startedAt,
            body: typeof response.data === 'string'
                ? response.data
                : JSON.stringify(response.data ?? ''),
            headers: response.headers,
            finalUrl: currentUrl.href,
            ...totalTimings
        };
    }
}

async function checkHttp(monitor, options = {}) {
    const timeoutMs = Number(monitor.timeout_ms) || DEFAULT_TIMEOUT_MS;

    if (
        !Number.isInteger(timeoutMs) ||
        timeoutMs < 1 ||
        timeoutMs > MAX_TIMEOUT_MS
    ) {
        throw new Error(
            `timeout_ms must be between 1 and ${MAX_TIMEOUT_MS}`
        );
    }

    // timeout_ms is a hard limit for the whole check: DNS validation,
    // every redirect hop and the body download together.
    const controller = new AbortController();
    let timer;

    const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
            controller.abort();
            reject(createTimeoutError(timeoutMs));
        }, timeoutMs);
    });

    try {
        return await Promise.race([
            performCheck(monitor, options, {
                timeoutMs,
                signal: controller.signal
            }),
            deadline
        ]);
    } finally {
        clearTimeout(timer);
    }
}

module.exports = { checkHttp };
