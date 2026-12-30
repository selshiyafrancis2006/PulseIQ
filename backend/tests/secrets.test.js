const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { loadSecrets } = require('../scripts/secrets');

let folder;
let file;

beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pulseiq-secrets-'));
    file = path.join(folder, 'secrets.json');
});

afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

test('creates the file once and reuses it', () => {
    const first = {};
    const second = {};

    loadSecrets(file, first);
    loadSecrets(file, second);

    expect(first.JWT_SECRET).toHaveLength(96);
    expect(second).toEqual(first);
    expect(fs.readdirSync(folder)).toEqual(['secrets.json']);
});

test('instances starting together end up with the same secrets', async () => {
    const script = `
        const { loadSecrets } = require(${JSON.stringify(require.resolve('../scripts/secrets'))});
        const env = {};
        loadSecrets(${JSON.stringify(file)}, env);
        process.stdout.write(JSON.stringify(env));
    `;
    const start = () => new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ['-e', script]);
        let output = '';
        child.stdout.on('data', (data) => { output += data; });
        // 'close', not 'exit': the output may still be arriving at exit.
        child.on('close', (code) => (code ? reject(new Error(`exit ${code}`)) : resolve(JSON.parse(output).JWT_SECRET)));
    });

    const results = await Promise.all(Array.from({ length: 8 }, start));

    expect(new Set(results).size).toBe(1);
    expect(fs.readdirSync(folder)).toEqual(['secrets.json']);
});

test('keeps values from the environment and refuses a damaged file', () => {
    const env = { JWT_SECRET: 'mine', NOTIFICATION_ENCRYPTION_KEY: 'also mine' };
    loadSecrets(file, env);
    expect(fs.existsSync(file)).toBe(false);

    fs.writeFileSync(file, '{broken');
    expect(() => loadSecrets(file, {})).toThrow(SyntaxError);
});
