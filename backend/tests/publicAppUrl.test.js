const { publicAppUrl } = require('../src/utils/publicAppUrl');

const originalEnv = {
    NODE_ENV: process.env.NODE_ENV,
    APP_URL: process.env.APP_URL,
    CORS_ORIGINS: process.env.CORS_ORIGINS
};

function restoreEnv() {
    for (const [key, value] of Object.entries(originalEnv)) {
        if (value === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = value;
        }
    }
}

beforeEach(() => {
    process.env.NODE_ENV = 'production';
    delete process.env.APP_URL;
    delete process.env.CORS_ORIGINS;
});

afterAll(restoreEnv);

test('accepts HTTPS production URLs', () => {
    process.env.APP_URL = 'https://pulseiq.example.com/';
    expect(publicAppUrl()).toBe('https://pulseiq.example.com');
});

test('rejects HTTP production URLs', () => {
    process.env.APP_URL = 'http://pulseiq.example.com';
    expect(publicAppUrl()).toBeNull();
});

test.each([
    'not-a-url',
    'ftp://pulseiq.example.com',
    'https://localhost:5173',
    'https://127.0.0.1:8080',
    'https://user:password@example.com'
])('rejects unsafe production URL: %s', (url) => {
    process.env.APP_URL = url;
    expect(publicAppUrl()).toBeNull();
});

test('returns null when production URL is missing', () => {
    expect(publicAppUrl()).toBeNull();
});

test('uses the first CORS origin when APP_URL is absent', () => {
    process.env.CORS_ORIGINS =
        'https://pulseiq.example.com,https://admin.example.com';

    expect(publicAppUrl()).toBe('https://pulseiq.example.com');
});

test('allows localhost fallback in development', () => {
    process.env.NODE_ENV = 'development';
    expect(publicAppUrl()).toBe('http://localhost:5173');
});

test('allows HTTP URLs in development', () => {
    process.env.NODE_ENV = 'development';
    process.env.APP_URL = 'http://localhost:8080/';

    expect(publicAppUrl()).toBe('http://localhost:8080');
});
