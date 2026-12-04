jest.mock('../src/services/httpCheck.service', () => ({
    checkHttp: jest.fn()
}));

const { checkHttp } = require('../src/services/httpCheck.service');
const { runApiTest, MAX_RUN_MS } = require('../src/services/apiTestRunner.service');

describe('apiTestRunner', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    test('executes ordered steps and reuses an extracted token', async () => {
        checkHttp
            .mockResolvedValueOnce({
                statusCode: 200,
                body: JSON.stringify({ data: { token: 'secret-token' } })
            })
            .mockResolvedValueOnce({
                statusCode: 200,
                body: JSON.stringify({ data: { id: 42, name: 'PulseIQ' } })
            });

        const result = await runApiTest({
            steps: [
                {
                    name: 'Login',
                    method: 'POST',
                    url: 'https://example.com/login',
                    body: { email: 'test@example.com' },
                    assertions: { status: 200 },
                    extract: { authToken: 'data.token' }
                },
                {
                    name: 'Fetch profile',
                    method: 'GET',
                    url: 'https://example.com/profile',
                    headers: {
                        Authorization: 'Bearer {{authToken}}'
                    },
                    assertions: {
                        status: 200,
                        body: {
                            'data.id': 42,
                            'data.name': 'PulseIQ'
                        }
                    }
                }
            ]
        });

        expect(result.status).toBe('passed');
        expect(result.failedStep).toBeNull();
        expect(result.results).toHaveLength(2);
        expect(result.results.every(step => step.passed)).toBe(true);

        expect(checkHttp).toHaveBeenCalledTimes(2);
        expect(checkHttp.mock.calls[1][0].headers.Authorization)
            .toBe('Bearer secret-token');

        // Secrets must not appear in persisted-ready results.
        expect(JSON.stringify(result)).not.toContain('secret-token');
    });

    test('stops at the first failed assertion', async () => {
        checkHttp.mockResolvedValueOnce({
            statusCode: 503,
            body: JSON.stringify({ message: 'Unavailable' })
        });

        const result = await runApiTest({
            steps: [
                {
                    name: 'Check service',
                    method: 'GET',
                    url: 'https://example.com/health',
                    assertions: { status: 200 }
                },
                {
                    name: 'Must not run',
                    method: 'GET',
                    url: 'https://example.com/profile'
                }
            ]
        });

        expect(result.status).toBe('failed');
        expect(result.failedStep).toBe(1);
        expect(result.results).toHaveLength(1);
        expect(result.results[0].passed).toBe(false);
        expect(checkHttp).toHaveBeenCalledTimes(1);
    });

    test('stops when a required extraction is missing', async () => {
        checkHttp.mockResolvedValueOnce({
            statusCode: 200,
            body: JSON.stringify({ data: {} })
        });

        const result = await runApiTest({
            steps: [
                {
                    name: 'Login',
                    method: 'POST',
                    url: 'https://example.com/login',
                    extract: { authToken: 'data.token' }
                },
                {
                    name: 'Profile',
                    method: 'GET',
                    url: 'https://example.com/profile',
                    headers: {
                        Authorization: 'Bearer {{authToken}}'
                    }
                }
            ]
        });

        expect(result.status).toBe('failed');
        expect(result.failedStep).toBe(1);
        expect(result.results).toHaveLength(1);
        expect(result.results[0].assertions).toContainEqual({
            type: 'extract',
            path: 'data.token',
            passed: false
        });
        expect(checkHttp).toHaveBeenCalledTimes(1);
    });

    test('does not commit partial extractions when a step fails', async () => {
        checkHttp.mockResolvedValueOnce({
            statusCode: 200,
            body: JSON.stringify({
                data: { token: 'temporary-secret' }
            })
        });

        const result = await runApiTest({
            steps: [
                {
                    name: 'Extract values',
                    method: 'POST',
                    url: 'https://example.com/login',
                    extract: {
                        authToken: 'data.token',
                        missingValue: 'data.missing'
                    }
                },
                {
                    name: 'Must not run',
                    method: 'GET',
                    url: 'https://example.com/profile',
                    headers: {
                        Authorization: 'Bearer {{authToken}}'
                    }
                }
            ]
        });

        expect(result.status).toBe('failed');
        expect(result.failedStep).toBe(1);
        expect(result.results).toHaveLength(1);
        expect(checkHttp).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(result)).not.toContain('temporary-secret');
    });
    test('does not expose request errors in results', async () => {
        checkHttp.mockRejectedValueOnce(
            new Error('Request failed for https://example.com/?token=secret')
        );

        const result = await runApiTest({
            steps: [
                {
                    method: 'GET',
                    url: 'https://example.com/?token=secret'
                }
            ]
        });

        expect(result.status).toBe('failed');
        expect(result.failedStep).toBe(1);
        expect(JSON.stringify(result)).not.toContain('token=secret');
        expect(JSON.stringify(result)).not.toContain('Request failed for');
    });

    test('rejects more than ten steps before sending requests', async () => {
        const steps = Array.from({ length: 11 }, () => ({
            method: 'GET',
            url: 'https://example.com'
        }));

        await expect(runApiTest({ steps })).rejects.toThrow(
            'steps must contain between 1 and 10 steps'
        );

        expect(checkHttp).not.toHaveBeenCalled();
    });

    test('rejects unsupported methods before sending requests', async () => {
        await expect(runApiTest({
            steps: [{
                method: 'TRACE',
                url: 'https://example.com'
            }]
        })).rejects.toThrow('unsupported HTTP method');

        expect(checkHttp).not.toHaveBeenCalled();
    });
    describe('Tier 1 regressions', () => {
        const step = extra => ({
            method: 'GET',
            url: 'https://example.com/health',
            ...extra
        });

        test('a 500 with no assertions fails', async () => {
            checkHttp.mockResolvedValueOnce({ statusCode: 500, body: '' });

            const result = await runApiTest({ steps: [step()] });

            expect(result.status).toBe('failed');
            expect(result.failedStep).toBe(1);
        });

        test('a 2xx with no assertions passes', async () => {
            checkHttp.mockResolvedValueOnce({ statusCode: 204, body: '' });

            const result = await runApiTest({ steps: [step()] });

            expect(result.status).toBe('passed');
        });

        test('an explicit status assertion can expect a non-2xx status', async () => {
            checkHttp.mockResolvedValueOnce({ statusCode: 404, body: '' });

            const result = await runApiTest({
                steps: [step({ assertions: { status: 404 } })]
            });

            expect(result.status).toBe('passed');
        });

        test('body assertions alone do not hide a 500', async () => {
            checkHttp.mockResolvedValueOnce({
                statusCode: 500,
                body: JSON.stringify({ ok: true })
            });

            const result = await runApiTest({
                steps: [step({ assertions: { body: { ok: true } } })]
            });

            expect(result.status).toBe('failed');
        });

        test.each([
            ['assertion', { assertion: { status: 200 } }],
            ['assertions.statusCode', { assertions: { statusCode: 200 } }],
            ['assertions.bodies', { assertions: { bodies: {} } }],
            ['header', { header: {} }]
        ])('rejects the unknown field %s', async (label, extra) => {
            await expect(
                runApiTest({ steps: [step(extra)] })
            ).rejects.toThrow(/^Step 1 has an unknown/);

            expect(checkHttp).not.toHaveBeenCalled();
        });

        test('a step is stopped at its own timeout even if the request hangs', async () => {
            checkHttp.mockImplementationOnce(() => new Promise(() => {}));

            const startedAt = Date.now();
            const result = await runApiTest({
                steps: [step({ timeout_ms: 200 })]
            });

            expect(Date.now() - startedAt).toBeLessThan(1500);
            expect(result.status).toBe('failed');
            expect(result.results[0].error).toBe('Step timed out');
        });

        test('the step timeout passed to checkHttp is never above the run limit', async () => {
            checkHttp.mockResolvedValue({ statusCode: 200, body: '' });

            await runApiTest({
                steps: [step({ timeout_ms: 30000 })]
            });

            expect(checkHttp.mock.calls[0][0].timeout_ms).toBeLessThanOrEqual(30000);
            expect(Number.isInteger(checkHttp.mock.calls[0][0].timeout_ms)).toBe(true);
        });

        test('the run deadline stops later steps', async () => {
            jest.useFakeTimers({ doNotFake: ['nextTick'] });
            jest.setSystemTime(0);

            try {
                checkHttp.mockImplementationOnce(async () => {
                    jest.setSystemTime(MAX_RUN_MS + 1);
                    return { statusCode: 200, body: '' };
                });

                const result = await runApiTest({
                    steps: [step(), step({ name: 'late' })]
                });

                expect(result.status).toBe('failed');
                expect(result.failedStep).toBe(2);
                expect(result.results[1].error).toBe('Run time limit exceeded');
                expect(checkHttp).toHaveBeenCalledTimes(1);
            } finally {
                jest.useRealTimers();
            }
        });

        test('an expected value can reference a variable and keeps its type', async () => {
            checkHttp
                .mockResolvedValueOnce({
                    statusCode: 200,
                    body: JSON.stringify({ id: 42, active: true })
                })
                .mockResolvedValueOnce({
                    statusCode: 200,
                    body: JSON.stringify({ data: { id: 42, active: true } })
                });

            const result = await runApiTest({
                steps: [
                    step({ extract: { id: 'id', active: 'active' } }),
                    step({
                        assertions: {
                            body: {
                                'data.id': '{{id}}',
                                'data.active': '{{active}}'
                            }
                        }
                    })
                ]
            });

            expect(result.status).toBe('passed');
        });

        test('a variable inside a longer expected string is still text', async () => {
            checkHttp
                .mockResolvedValueOnce({
                    statusCode: 200,
                    body: JSON.stringify({ id: 42 })
                })
                .mockResolvedValueOnce({
                    statusCode: 200,
                    body: JSON.stringify({ label: 'item-42' })
                });

            const result = await runApiTest({
                steps: [
                    step({ extract: { id: 'id' } }),
                    step({ assertions: { body: { label: 'item-{{id}}' } } })
                ]
            });

            expect(result.status).toBe('passed');
        });

        test('a wrong typed variable value still fails', async () => {
            checkHttp
                .mockResolvedValueOnce({
                    statusCode: 200,
                    body: JSON.stringify({ id: 42 })
                })
                .mockResolvedValueOnce({
                    statusCode: 200,
                    body: JSON.stringify({ data: { id: '42' } })
                });

            const result = await runApiTest({
                steps: [
                    step({ extract: { id: 'id' } }),
                    step({ assertions: { body: { 'data.id': '{{id}}' } } })
                ]
            });

            expect(result.status).toBe('failed');
            expect(result.failedStep).toBe(2);
        });

        test('an unavailable variable in an expected value fails the step safely', async () => {
            checkHttp.mockResolvedValueOnce({
                statusCode: 200,
                body: JSON.stringify({ id: 1 })
            });

            const result = await runApiTest({
                steps: [step({ assertions: { body: { id: '{{missing}}' } } })]
            });

            expect(result.status).toBe('failed');
            expect(result.results[0].error).toBe('Request or step processing failed');
        });

        test('body comparison ignores object key order', async () => {
            checkHttp.mockResolvedValueOnce({
                statusCode: 200,
                body: JSON.stringify({ user: { name: 'a', role: 'admin' } })
            });

            const result = await runApiTest({
                steps: [step({
                    assertions: {
                        body: { user: { role: 'admin', name: 'a' } }
                    }
                })]
            });

            expect(result.status).toBe('passed');
        });

        test('body comparison still respects array order and values', async () => {
            checkHttp.mockResolvedValueOnce({
                statusCode: 200,
                body: JSON.stringify({ items: [1, 2] })
            });

            const result = await runApiTest({
                steps: [step({ assertions: { body: { items: [2, 1] } } })]
            });

            expect(result.status).toBe('failed');
        });
    });
});

