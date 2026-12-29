const net = require('net');
const { server } = require('../src/app');

let port;

beforeAll((done) => {
    server.listen(0, '127.0.0.1', () => {
        ({ port } = server.address());
        done();
    });
});

afterAll((done) => {
    server.close(done);
});

// Opens /ws by hand, to send what a normal client library never would.
function rawUpgrade({ host = `127.0.0.1:${port}`, frame } = {}) {
    return new Promise((resolve, reject) => {
        const socket = net.connect(port, '127.0.0.1', () => {
            socket.write(
                'GET /ws HTTP/1.1\r\n' +
                `Host: ${host}\r\n` +
                'Upgrade: websocket\r\n' +
                'Connection: Upgrade\r\n' +
                'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
                'Sec-WebSocket-Version: 13\r\n\r\n'
            );
        });
        let response = '';

        socket.once('data', () => {
            if (frame) socket.write(frame);
        });
        socket.on('data', (chunk) => { response += chunk.toString('latin1'); });
        socket.on('error', reject);
        socket.setTimeout(1000, () => socket.destroy());
        socket.on('close', () => resolve(response));
    });
}

test('an unmasked frame does not crash the server', async () => {
    const response = await rawUpgrade({ frame: Buffer.from([0x81, 0x01, 0x61]) });

    expect(response).toContain('101 Switching Protocols');
});

test('a malformed Host header does not crash the server', async () => {
    const response = await rawUpgrade({ host: 'bad host' });

    expect(response).toContain('101 Switching Protocols');
});
