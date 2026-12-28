const WebSocket = require('ws');

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGINS = 'https://app.pulseiq.test';

const { server } = require('../src/app');

let port;

beforeAll((done) => {
    server.listen(0, () => {
        port = server.address().port;
        done();
    });
});

afterAll((done) => {
    server.close(done);
});

function connect(origin) {
    return new Promise((resolve, reject) => {
        const options = origin
            ? { headers: { Origin: origin } }
            : {};

        const socket = new WebSocket(
            `ws://127.0.0.1:${port}/?channel=logs`,
            options
        );

        socket.on('open', () => {
            socket.on('close', (code) => resolve({ code }));
        });

        socket.on('unexpected-response', (request, response) => {
            response.resume();
            resolve({ status: response.statusCode });
        });

        socket.on('error', (error) => {
            if (!socket.listenerCount('unexpected-response')) {
                reject(error);
            }
        });
    });
}

describe('WebSocket origin validation', () => {
    test('accepts an approved origin', async () => {
        const result = await connect('https://app.pulseiq.test');

        // Handshake succeeds; missing JWT is rejected by the connection handler.
        expect(result.code).toBe(4401);
    });

    test('rejects an unapproved origin with HTTP 403', async () => {
        const result = await connect('https://attacker.example');

        expect(result.status).toBe(403);
    });

    test('allows clients without an Origin header', async () => {
        const result = await connect();

        expect(result.code).toBe(4401);
    });
});
