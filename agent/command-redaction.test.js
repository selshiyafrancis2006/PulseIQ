const test = require('node:test');
const assert = require('node:assert/strict');

const { MAX_COMMAND_LENGTH, redactCommand } = require('./command-redaction');

const assertHidden = (command, secret) => {
    const result = redactCommand(command);

    assert.ok(!result.includes(secret), `"${command}" became "${result}"`);
    assert.ok(result.includes('***'), `no mask in "${result}"`);
};

test('hides credentials in the usual places', () => {
    assertHidden('node app.js --password hunter2', 'hunter2');
    assertHidden('node app.js --password="two words"', 'two words');
    assertHidden('app --client-secret=abc123', 'abc123');
    assertHidden('env PGPASSWORD=hunter2 psql', 'hunter2');
    assertHidden('app DB_PASS=hunter2', 'hunter2');
    assertHidden('psql postgres://admin:hunter2@db:5432/app', 'hunter2');
    assertHidden('git clone https://ghtoken123@github.com/a/b', 'ghtoken123');
    assertHidden('curl -H "Authorization: Bearer abcdef123456" http://x', 'abcdef123456');
    assertHidden('curl -H "X-API-Key: k1234" http://x', 'k1234');
    assertHidden('curl -H "Authorization: Token abc123" http://x', 'abc123');
    assertHidden('curl -H "Authorization: Bearer ab1" http://x', 'ab1');
    assertHidden('curl -d \'{"password":"hunter2"}\' http://x', 'hunter2');
    assertHidden('curl "http://x/?token=abc123&a=1"', 'abc123');
    assertHidden('curl -u admin:hunter2 http://x', 'hunter2');
    assertHidden('mysql -u root -phunter2 shop', 'hunter2');
    assertHidden('sshpass -p hunter2 ssh a@b', 'hunter2');
    assertHidden('redis-cli -a hunter2 ping', 'hunter2');
});

test('hides known token formats and long random strings with no flag', () => {
    assertHidden(`tool ghp_${'a1'.repeat(15)}`, 'ghp_');
    assertHidden('tool sk-abcdefghijklmnop1234', 'sk-abc');
    assertHidden('tool AKIAABCDEFGHIJKLMNOP', 'AKIA');
    assertHidden('tool eyJhbGciOiJIUzI1.eyJzdWIiOiIx.c2ln', 'eyJ');
    assertHidden('tool 0f8b6c1e2d9a4b7c8e1f2a3b4c5d6e7f', '0f8b6c1e');
});

test('leaves ordinary command lines readable', () => {
    for (const command of [
        '/usr/lib/postgresql/16/bin/postgres -D /var/lib/postgresql/16/main',
        'node /srv/app/server.js --port 5000',
        '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --type=renderer',
        'python3 -m http.server 8000',
        'ssh -p 22 deploy@example.com'
    ]) {
        assert.equal(redactCommand(command), command);
    }
});

test('truncates after redacting and strips control characters', () => {
    const long = redactCommand(`run ${'word '.repeat(200)}`);

    assert.equal(long.length, MAX_COMMAND_LENGTH);
    assert.ok(long.endsWith('\u2026'));

    // the secret sits across the cut: it is masked, not half shown
    const edge = redactCommand(`${'x '.repeat(142)}--password supersecretvalue`);

    assert.ok(!edge.includes('supers'));
    assert.equal(redactCommand('a\u0000b\n\tc'), 'a b c');
});

test('returns null for empty or non-string input', () => {
    assert.equal(redactCommand(''), null);
    assert.equal(redactCommand('   '), null);
    assert.equal(redactCommand(undefined), null);
});
