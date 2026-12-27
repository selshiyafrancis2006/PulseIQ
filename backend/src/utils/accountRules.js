const MIN_PASSWORD_LENGTH = 8;
// bcrypt ignores everything after 72 bytes.
const MAX_PASSWORD_BYTES = 72;

const normalizeEmail = (value) =>
    typeof value === 'string' ? value.trim().toLowerCase() : '';

const isValidEmail = (value) =>
    value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

// Returns why a new password is not accepted, or null.
function passwordError(value) {
    if (typeof value !== 'string' || value.length < MIN_PASSWORD_LENGTH) {
        return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
    }

    if (Buffer.byteLength(value) > MAX_PASSWORD_BYTES) {
        return `Password must be at most ${MAX_PASSWORD_BYTES} bytes`;
    }

    return null;
}

module.exports = { normalizeEmail, isValidEmail, passwordError };
