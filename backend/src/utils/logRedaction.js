// Removes secrets from log text and attributes. Used by the agent, the Node
// logger and the backend; the copies in agent/ and backend/ must stay equal.
// A best effort, not a guarantee.
//
// Every pattern starts behind a lookbehind, so a long run of letters is
// scanned once instead of once per character.

const REDACTED = '[REDACTED]';

const SECRET_NAME =
    /passw|pwd|secret|token|api[-_.]?key|access[-_.]?key|private[-_.]?key|credential|cookie|authorization|signature/i;

const CREDENTIALS = /(?<![\w-])(bearer|basic)\s+[\w.~+/=-]{8,}/gi;
// "Authorization: <scheme> <credential>". PAIR alone would hide only the scheme.
const AUTH_SCHEMES = 'bearer|basic|token|api[-_]?key|key|sso-key|oauth|jwt|bot|splunk|digest';
const AUTH_HEADER = new RegExp(
    `(?<![\\w.-])([\\w.-]*?authorization["']?[ \\t]*[=:][ \\t]*["']?)` +
    // Digest spreads its secret over several parameters, so the line goes.
    `(?:(digest)[ \\t]+[^\\r\\n]+|(${AUTH_SCHEMES})[ \\t]+(?:="[^"\\r\\n]*"|[^\\s,;&}"'])+)`,
    'gi'
);
const SCHEME_ONLY = new RegExp(`^(?:${AUTH_SCHEMES})$`, 'i');
const URL_USERINFO = /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/)[^\s/?#"'@]+@/gi;
const KNOWN_TOKENS =
    /(?<![\w-])(?:sk-[\w-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[\w-]{30,}|eyJ[\w-]{8,}\.[\w-]+\.[\w-]+)/g;
// name=value, name: value and "name":"value", only for secret names. Matching
// every pair would let "Error: token=abc" hide the second one.
const PAIR = new RegExp(
    `(?<![\\w.-])((?=[\\w.-]*?(?:${SECRET_NAME.source}))[\\w.-]+)` +
    `(["']?\\s*[=:]\\s*)("(?:[^"\\\\\\n]|\\\\.)*"|'[^'\\n]*'|[^\\s,;&}"']+)`,
    'gi'
);

function redactText(text) {
    return text
        .replace(AUTH_HEADER, (match, prefix, digest, scheme) => `${prefix}${digest || scheme} ${REDACTED}`)
        .replace(CREDENTIALS, `$1 ${REDACTED}`)
        .replace(URL_USERINFO, `$1${REDACTED}@`)
        .replace(KNOWN_TOKENS, REDACTED)
        .replace(PAIR, (match, name, separator, value, offset, input) => {
            // The scheme stays readable when its credential is already hidden.
            if (/^(bearer|basic)$/i.test(value)) return match;
            if (SCHEME_ONLY.test(value) && input.startsWith(` ${REDACTED}`, offset + match.length)) {
                return match;
            }

            const quote = value[0] === '"' || value[0] === "'" ? value[0] : '';

            return `${name}${separator}${quote}${REDACTED}${quote}`;
        });
}

// Copies a value, redacting strings and anything stored under a secret name.
// NUL characters and unpaired surrogates are removed because PostgreSQL
// rejects them.
function cleanString(value) {
    return redactText(
        value
            .replace(/\0/g, '')
            .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD')
    );
}

function cleanValue(value, depth = 0) {
    if (typeof value === 'string') return cleanString(value.slice(0, 16000));
    if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
    if (typeof value === 'bigint') return String(value);
    if (typeof value === 'boolean' || value === null) return value;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();

    if (typeof value !== 'object') return undefined;
    if (depth >= 6) return '[TRUNCATED]';

    if (value instanceof Error) {
        return cleanValue(
            { name: value.name, message: value.message, stack: value.stack },
            depth
        );
    }

    if (Array.isArray(value)) {
        return value.slice(0, 100).map((item) => cleanValue(item, depth + 1) ?? null);
    }

    return Object.fromEntries(
        Object.entries(value)
            .slice(0, 100)
            .map(([key, item]) => [
                cleanString(key.slice(0, 200)),
                SECRET_NAME.test(key) ? REDACTED : cleanValue(item, depth + 1)
            ])
    );
}

module.exports = { REDACTED, cleanString, cleanValue };
