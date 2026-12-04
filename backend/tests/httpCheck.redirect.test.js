const http = require('node:http');
const { checkHttp } = require('../src/services/httpCheck.service');

// Two servers on different ports are two different origins.
describe('checkHttp redirects and deadlines', () => {
    let origin;
    let other;
    let originUrl;
    let otherUrl;
    let received;

    const listen = server => new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });

    const record = (name, req, body) => {
        received.push({
            server: name,
            method: req.method,
            url: req.url,
            headers: req.headers,
            body
        });
    };

    beforeEach(async () => {
        received = [];

        other = http.createServer((req, res) => {
            const chunks = [];
            req.on('data', chunk => chunks.push(chunk));
            req.on('end', () => {
                record('other', req, Buffer.concat(chunks).toString());
                res.writeHead(200, { 'Content-Type': 'text/plain' });
                res.end('landed');
            });
        });
        await listen(other);
        otherUrl = `http://127.0.0.1:${other.address().port}`;

        origin = http.createServer((req, res) => {
            const chunks = [];
            req.on('data', chunk => chunks.push(chunk));
            req.on('end', () => {
                record('origin', req, Buffer.concat(chunks).toString());

                const redirect = (status, location) => {
                    res.writeHead(status, { Location: location });
                    res.end();
                };

                if (req.url === '/to-other-303') return redirect(303, `${otherUrl}/landing`);
                if (req.url === '/to-other-307') return redirect(307, `${otherUrl}/landing`);
                if (req.url === '/same-303') return redirect(303, '/landing');
                if (req.url === '/same-307') return redirect(307, '/landing');
                if (req.url === '/slow') return; // never answers
                if (req.url === '/drip') {
                    res.writeHead(200);
                    const timer = setInterval(() => res.write('x'), 50);
                    res.on('close', () => clearInterval(timer));
                    return;
                }

                res.writeHead(200, { 'Content-Type': 'text/plain' });
                res.end('ok');
            });
        });
        await listen(origin);
        originUrl = `http://127.0.0.1:${origin.address().port}`;
    });

    afterEach(async () => {
        origin.closeAllConnections?.();
        other.closeAllConnections?.();
        await Promise.all([origin, other].map(
            server => new Promise(resolve => server.close(resolve))
        ));
    });

    const validateUrl = async input => {
        const url = new URL(input);
        const ports = [origin, other].map(server => server.address().port);

        if (url.hostname !== '127.0.0.1' || !ports.includes(Number(url.port))) {
            throw new Error('Test URL is not a local test server');
        }

        return { url, hostname: url.hostname, addresses: [{ address: '127.0.0.1' }] };
    };

    const secretHeaders = {
        Authorization: 'Bearer top-secret',
        'X-API-Key': 'key-secret',
        Cookie: 'sid=secret',
        'X-Trace': 'harmless'
    };

    test('a cross-origin 303 drops credentials, body and body headers', async () => {
        const result = await checkHttp({
            url: `${originUrl}/to-other-303`,
            method: 'POST',
            headers: { ...secretHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ password: 'hunter2' })
        }, { validateUrl });

        expect(result.statusCode).toBe(200);

        const landing = received.find(r => r.server === 'other');

        expect(landing.method).toBe('GET');
        expect(landing.body).toBe('');
        expect(landing.headers.authorization).toBeUndefined();
        expect(landing.headers['x-api-key']).toBeUndefined();
        expect(landing.headers.cookie).toBeUndefined();
        expect(landing.headers['content-type']).toBeUndefined();
        expect(landing.headers['x-trace']).toBe('harmless');
        expect(JSON.stringify(landing)).not.toContain('hunter2');
    });

    test('a same-origin 303 becomes GET without a body but keeps credentials', async () => {
        await checkHttp({
            url: `${originUrl}/same-303`,
            method: 'POST',
            headers: { ...secretHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ a: 1 })
        }, { validateUrl });

        const landing = received.filter(r => r.url === '/landing').pop();

        expect(landing.method).toBe('GET');
        expect(landing.body).toBe('');
        expect(landing.headers['content-type']).toBeUndefined();
        expect(landing.headers.authorization).toBe('Bearer top-secret');
    });

    test('a same-origin 307 keeps the method and body', async () => {
        await checkHttp({
            url: `${originUrl}/same-307`,
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ a: 1 })
        }, { validateUrl });

        const landing = received.filter(r => r.url === '/landing').pop();

        expect(landing.method).toBe('POST');
        expect(landing.body).toBe('{"a":1}');
    });

    test('a cross-origin 307 with a body is refused instead of leaking it', async () => {
        await expect(checkHttp({
            url: `${originUrl}/to-other-307`,
            method: 'POST',
            headers: secretHeaders,
            body: JSON.stringify({ password: 'hunter2' })
        }, { validateUrl })).rejects.toThrow(/another origin/);

        expect(received.some(r => r.server === 'other')).toBe(false);
    });

    test('a cross-origin 307 without a body still strips credentials', async () => {
        await checkHttp({
            url: `${originUrl}/to-other-307`,
            method: 'GET',
            headers: secretHeaders
        }, { validateUrl });

        const landing = received.find(r => r.server === 'other');

        expect(landing.headers.authorization).toBeUndefined();
        expect(landing.headers['x-api-key']).toBeUndefined();
        expect(landing.headers['x-trace']).toBe('harmless');
    });

    test('timeout_ms is a total deadline, not an idle timeout', async () => {
        const startedAt = Date.now();

        await expect(checkHttp(
            { url: `${originUrl}/drip`, timeout_ms: 300 },
            { validateUrl }
        )).rejects.toMatchObject({ code: 'ETIMEDOUT' });

        expect(Date.now() - startedAt).toBeLessThan(1500);
    });

    test('a request that never answers is stopped at timeout_ms', async () => {
        const startedAt = Date.now();

        await expect(checkHttp(
            { url: `${originUrl}/slow`, timeout_ms: 300 },
            { validateUrl }
        )).rejects.toMatchObject({ code: 'ETIMEDOUT' });

        expect(Date.now() - startedAt).toBeLessThan(1500);
    });

    test('a slow DNS validation counts against the deadline', async () => {
        const slowValidator = () => new Promise(() => {});
        const startedAt = Date.now();

        await expect(checkHttp(
            { url: `${originUrl}/ok`, timeout_ms: 300 },
            { validateUrl: slowValidator }
        )).rejects.toMatchObject({ code: 'ETIMEDOUT' });

        expect(Date.now() - startedAt).toBeLessThan(1500);
    });
});
