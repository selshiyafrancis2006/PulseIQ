const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { cleanString } = require('./log-redaction');

test('hides the credential after any authorization scheme', () => {
    const cases = [
        ['Authorization: Token abc123def456', 'Authorization: Token [REDACTED]'],
        ['authorization=ApiKey abc123def456 next', 'authorization=ApiKey [REDACTED] next'],
        ['Proxy-Authorization: Bearer abc', 'Proxy-Authorization: Bearer [REDACTED]'],
        ['Authorization: Basic dXNlcjpwYXNz', 'Authorization: Basic [REDACTED]'],
        ['HTTP_AUTHORIZATION: token abc123', 'HTTP_AUTHORIZATION: token [REDACTED]'],
        ['Authorization: Token token="abc123def456"', 'Authorization: Token [REDACTED]'],
        ['Authorization: Digest username="a", response="abc123"', 'Authorization: Digest [REDACTED]']
    ];

    for (const [input, expected] of cases) assert.equal(cleanString(input), expected);
});

test('leaves ordinary wording about tokens alone', () => {
    const text = 'Invalid token provided by client';

    assert.equal(cleanString(text), text);
});

test('the agent and backend copies stay equal', () => {
    const read = (file) => fs.readFileSync(path.join(__dirname, file), 'utf8');

    assert.equal(read('log-redaction.js'), read('../backend/src/utils/logRedaction.js'));
});
