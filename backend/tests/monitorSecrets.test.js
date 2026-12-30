const { MASK, presentMonitor, restoreHeaders } = require('../src/utils/monitorSecrets');

const monitor = {
    headers: { Authorization: 'Bearer abc', 'X-Auth-Key': 'k', Accept: 'text/plain' },
    body: '{"password":"p"}'
};

test('sensitive header values never reach an editor or owner', () => {
    const shown = presentMonitor(monitor, 'owner');
    expect(shown.headers).toEqual({ Authorization: MASK, 'X-Auth-Key': MASK, Accept: 'text/plain' });
    expect(shown.body).toBe(monitor.body);
});

test('a viewer sees no header values and no body', () => {
    const shown = presentMonitor(monitor, 'viewer');
    expect(Object.values(shown.headers)).toEqual([MASK, MASK, MASK]);
    expect(shown.body).toBeNull();
});

test('a masked value keeps the stored one on the same origin', () => {
    const result = restoreHeaders(
        { authorization: MASK }, monitor.headers, 'https://a.com/x', 'https://a.com/y'
    );
    expect(result.headers).toEqual({ authorization: 'Bearer abc' });
});

test('a stored credential cannot follow the URL to another origin', () => {
    for (const value of [MASK, 'Bearer abc']) {
        const result = restoreHeaders(
            { Authorization: value }, monitor.headers, 'https://a.com', 'https://evil.com'
        );
        expect(result.error).toMatch(/again/);
    }
});

test('a newly typed value may go to the new origin', () => {
    const result = restoreHeaders(
        { Authorization: 'Bearer new' }, monitor.headers, 'https://a.com', 'https://b.com'
    );
    expect(result.headers).toEqual({ Authorization: 'Bearer new' });
});

test('a mask with nothing stored is refused', () => {
    expect(restoreHeaders({ Cookie: MASK }, {}, 'https://a.com', 'https://a.com').error).toBeDefined();
});
