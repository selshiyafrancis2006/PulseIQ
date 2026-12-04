const crypto = require('crypto');

const ENCRYPTED_PREFIX = 'enc:v1:';
const ALGORITHM = 'aes-256-gcm';

const SECRET_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const MAX_SECRETS_PER_TEST = 20;
const MAX_SECRET_BYTES = 4096;

const SENSITIVE_NAME_PATTERN =
    /^(authorization|proxy-authorization|cookie|x-api-key)$|api[-_]?key|token|secret|password|passwd|credential|session/i;

function invalid(message) {
    const error = new Error(message);
    error.code = 'INVALID_API_TEST';
    return error;
}

function getKey() {
    // A dedicated key is preferred; the notification key is the fallback so
    // existing installs work without new configuration.
    const configured =
        process.env.API_TEST_ENCRYPTION_KEY ||
        process.env.NOTIFICATION_ENCRYPTION_KEY;

    if (typeof configured !== 'string' || !configured) {
        const error = new Error('Secret storage is not configured');
        error.code = 'SECRETS_NOT_CONFIGURED';
        throw error;
    }

    const key = Buffer.from(configured, 'base64');

    if (key.length !== 32 || key.toString('base64') !== configured) {
        const error = new Error('Secret storage is not configured');
        error.code = 'SECRETS_NOT_CONFIGURED';
        throw error;
    }

    return key;
}

// The owner and name are bound into the ciphertext so a stored value cannot
// be copied to another user or another variable name.
const aad = (userId, name) => Buffer.from(`api-test:${userId}:${name}`, 'utf8');

function encryptSecret(value, userId, name) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv(ALGORITHM, getKey(), iv);
    cipher.setAAD(aad(userId, name));

    const encrypted = Buffer.concat([
        cipher.update(value, 'utf8'),
        cipher.final()
    ]);

    return `${ENCRYPTED_PREFIX}${iv.toString('base64')}:` +
        `${cipher.getAuthTag().toString('base64')}:` +
        encrypted.toString('base64');
}

function decryptSecret(stored, userId, name) {
    if (typeof stored !== 'string' || !stored.startsWith(ENCRYPTED_PREFIX)) {
        throw new Error('Unsupported secret format');
    }

    const parts = stored.slice(ENCRYPTED_PREFIX.length).split(':');

    if (parts.length !== 3) {
        throw new Error('Invalid secret format');
    }

    const [iv, tag, data] = parts.map(part => Buffer.from(part, 'base64'));
    const decipher = crypto.createDecipheriv(ALGORITHM, getKey(), iv);
    decipher.setAAD(aad(userId, name));
    decipher.setAuthTag(tag);

    return Buffer.concat([
        decipher.update(data),
        decipher.final()
    ]).toString('utf8');
}

function decryptSecrets(stored, userId) {
    const values = Object.create(null);

    for (const [name, encrypted] of Object.entries(stored || {})) {
        values[name] = decryptSecret(encrypted, userId, name);
    }

    return values;
}

// changes: { NAME: "new value" } sets or replaces a secret, { NAME: null }
// removes it, and names that are not mentioned stay unchanged.
function mergeSecrets(existing, changes, userId) {
    const merged = { ...(existing || {}) };

    if (changes === undefined) {
        return merged;
    }

    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
        throw invalid('secrets must be an object of name/value pairs');
    }

    for (const [name, value] of Object.entries(changes)) {
        if (!SECRET_NAME_PATTERN.test(name)) {
            throw invalid(
                'Secret names must start with a letter and contain only ' +
                'letters, digits and underscores (64 characters at most)'
            );
        }

        if (value === null) {
            delete merged[name];
            continue;
        }

        if (
            typeof value !== 'string' ||
            !value ||
            Buffer.byteLength(value, 'utf8') > MAX_SECRET_BYTES
        ) {
            throw invalid(
                `Secret "${name}" must be a non-empty string of at most ` +
                `${MAX_SECRET_BYTES} bytes`
            );
        }

        merged[name] = encryptSecret(value, userId, name);
    }

    if (Object.keys(merged).length > MAX_SECRETS_PER_TEST) {
        throw invalid(`A test can have at most ${MAX_SECRETS_PER_TEST} secret variables`);
    }

    return merged;
}

// Extracted values must never replace a secret of the same name.
function findSecretConflict(steps, secretNames) {
    const names = new Set(secretNames);

    for (const [index, step] of (steps || []).entries()) {
        for (const name of Object.keys(step?.extract || {})) {
            if (names.has(name)) {
                return `Step ${index + 1} extracts "${name}", which is already a secret variable`;
            }
        }
    }

    return null;
}

// Non-blocking hints about literal credentials in a step definition. Values
// are never included in the message.
function findPlainSecretWarnings(steps) {
    const warnings = [];
    const isLiteral = value =>
        typeof value === 'string' && value.trim() !== '' && !value.includes('{{');

    const scanBody = (value, stepNumber, depth = 0) => {
        if (!value || typeof value !== 'object' || depth > 5) return;

        for (const [key, item] of Object.entries(value)) {
            if (SENSITIVE_NAME_PATTERN.test(key) && isLiteral(item)) {
                warnings.push(
                    `Step ${stepNumber} body field "${key.slice(0, 50)}" holds a literal value. ` +
                    'Store it as a secret variable and reference it as {{NAME}}.'
                );
            } else {
                scanBody(item, stepNumber, depth + 1);
            }
        }
    };

    for (const [index, step] of (Array.isArray(steps) ? steps : []).entries()) {
        const stepNumber = index + 1;

        for (const [header, value] of Object.entries(step?.headers || {})) {
            if (SENSITIVE_NAME_PATTERN.test(header) && isLiteral(value)) {
                warnings.push(
                    `Step ${stepNumber} header "${header.slice(0, 50)}" holds a literal value. ` +
                    'Store it as a secret variable and reference it as {{NAME}}.'
                );
            }
        }

        scanBody(step?.body, stepNumber);
    }

    return warnings.slice(0, 10);
}

module.exports = {
    SECRET_NAME_PATTERN,
    MAX_SECRETS_PER_TEST,
    encryptSecret,
    decryptSecret,
    decryptSecrets,
    mergeSecrets,
    findSecretConflict,
    findPlainSecretWarnings
};
