
const path = require('path');
const dotenv = require('dotenv');

// Load the project-root .env so tests can use POSTGRES_PASSWORD.
// Existing process.env values take precedence.
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

// Tests must never connect to the development database.
process.env.NODE_ENV = 'test';

process.env.DB_HOST =
    process.env.TEST_DB_HOST || process.env.DB_HOST || 'localhost';

process.env.DB_PORT =
    process.env.TEST_DB_PORT || process.env.DB_PORT || '5433';

process.env.DB_USER =
    process.env.TEST_DB_USER || 'postgres';

process.env.DB_PASSWORD =
    process.env.TEST_DB_PASSWORD ||
    process.env.POSTGRES_PASSWORD ||
    process.env.DB_PASSWORD;

process.env.DB_NAME =
    process.env.TEST_DB_NAME || 'pulseiq_test';

if (!process.env.DB_NAME.endsWith('_test')) {
    throw new Error(
        `Refusing to run tests against "${process.env.DB_NAME}". ` +
        'The test database name must end with "_test" because tests wipe all data.'
    );
}

if (!process.env.DB_PASSWORD) {
    throw new Error(
        'Test database password is missing. Set TEST_DB_PASSWORD or POSTGRES_PASSWORD.'
    );
}


// Channel tests store encrypted webhook URLs, so they need a key. A random
// per-process key keeps a fresh clone or CI run working without a .env file.
if (!process.env.NOTIFICATION_ENCRYPTION_KEY) {
    process.env.NOTIFICATION_ENCRYPTION_KEY =
        require('crypto').randomBytes(32).toString('base64');
}

// Integration tests start many runs for one user; keep the per-user run
// limit out of their way. The limiter has its own dedicated test.
process.env.API_TEST_RUN_LIMIT_PER_MINUTE =
    process.env.API_TEST_RUN_LIMIT_PER_MINUTE || '1000';

// Tests register and sign in many times from one address. The limiters are
// tested on their own with small limits.
process.env.LOGIN_ATTEMPTS_PER_ACCOUNT = process.env.LOGIN_ATTEMPTS_PER_ACCOUNT || '1000';
process.env.LOGIN_ATTEMPTS_PER_IP = process.env.LOGIN_ATTEMPTS_PER_IP || '1000';
process.env.REGISTRATIONS_PER_HOUR = process.env.REGISTRATIONS_PER_HOUR || '1000';
process.env.CHANNEL_TESTS_PER_10_MINUTES = process.env.CHANNEL_TESTS_PER_10_MINUTES || '1000';
