jest.mock('../src/services/httpCheck.service', () => ({
    checkHttp: jest.fn()
}));

const { checkHttp } = require('../src/services/httpCheck.service');
const { runApiTest, validateTest } = require('../src/services/apiTestRunner.service');

const response = {
    statusCode: 201,
    responseTimeMs: 120,
    headers: { 'content-type': 'application/json; charset=utf-8', 'x-trace': 'private-trace' },
    body: JSON.stringify({ name: 'PulseIQ', tags: ['a', { id: 1 }], nothing: null })
};

async function run(assertions, overrides = {}, secrets) {
    checkHttp.mockResolvedValueOnce({ ...response, ...overrides });

    return runApiTest(
        { steps: [{ method: 'GET', url: 'https://example.com', assertions }] },
        secrets ? { secrets } : {}
    );
}

beforeEach(() => jest.resetAllMocks());

describe('API test assertions', () => {
    test.each([
        ['a status range', { status: { min: 200, max: 299 } }],
        ['response time', { max_response_time_ms: 120 }],
        ['an exact header, any case', { headers: { 'X-Trace': 'private-trace' } }],
        ['part of a header', { headers_contain: { 'content-type': 'json' } }],
        ['header presence and absence', { headers_exist: { 'x-trace': true, 'set-cookie': false } }],
        ['response text', { text_contains: 'PulseIQ' }],
        ['part of a body string', { body_contains: { name: 'Pulse' } }],
        ['an array element', { body_contains: { tags: { id: 1 } } }],
        ['field presence and absence', { body_exists: { nothing: true, missing: false } }]
    ])('passes on %s', async (_label, assertions) => {
        const result = await run(assertions);

        expect(result.results[0].assertions.every(item => item.passed)).toBe(true);
        expect(result.status).toBe('passed');
    });

    test.each([
        ['a status outside the range', { status: { min: 200, max: 200 } }],
        ['a slow response', { max_response_time_ms: 119 }],
        ['a different header', { headers: { 'x-trace': 'other' } }],
        ['a missing header', { headers_contain: { etag: 'a' } }],
        ['an unwanted header', { headers_exist: { 'x-trace': false } }],
        ['missing text', { text_contains: 'absent' }],
        ['a missing element', { body_contains: { tags: 'z' } }],
        ['an unwanted field', { body_exists: { name: false } }]
    ])('fails on %s', async (_label, assertions) => {
        expect((await run(assertions)).status).toBe('failed');
    });

    test('never records header or body values', async () => {
        const result = await run({ headers: { 'x-trace': 'expected-private' } });

        expect(JSON.stringify(result)).not.toContain('private-trace');
        expect(JSON.stringify(result)).not.toContain('expected-private');
    });

    test('a status range does not accept a status outside it by default', async () => {
        const result = await run({ body_exists: { name: true } }, { statusCode: 500 });

        expect(result.status).toBe('failed');
    });

    test('"field absent" is not proven by a non-JSON response', async () => {
        const result = await run({ body_exists: { error: false } }, { body: '<html>' });

        expect(result.results[0].assertions[1].reason).toBe('response_not_json');
    });

    test('substitutes variables in the new assertions', async () => {
        const result = await run(
            { headers_contain: { 'x-trace': '{{PART}}' }, text_contains: '{{NAME}}' },
            {},
            { PART: 'private', NAME: 'PulseIQ' }
        );

        expect(result.status).toBe('passed');
    });

    test.each([
        [{ status: { min: 300, max: 200 } }],
        [{ status: { min: 200 } }],
        [{ status: '2xx' }],
        [{ max_response_time_ms: 0 }],
        [{ headers: { a: 1 } }],
        [{ headers_exist: { a: 'yes' } }],
        [{ body_exists: [] }],
        [{ text_contains: '' }]
    ])('rejects the definition %j', assertions => {
        expect(() => validateTest({
            steps: [{ method: 'GET', url: 'https://example.com', assertions }]
        })).toThrow(/^Step 1 /);
    });
});
