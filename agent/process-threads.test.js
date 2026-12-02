const test = require('node:test');
const assert = require('node:assert/strict');

const { readThreadCounts } = require('./process-threads');

test('reads /proc on Linux and skips processes that have exited', async () => {
    const counts = await readThreadCounts([1, 2], {
        platform: 'linux',
        readFile: async (file) => {
            if (file === '/proc/1/status') return 'Name:\tinit\nThreads:\t7\n';
            throw new Error('ENOENT');
        }
    });

    assert.deepEqual([...counts], [[1, 7]]);
});

test('parses the Windows output and keeps only the wanted pids', async () => {
    const counts = await readThreadCounts([4, 8], {
        platform: 'win32',
        powershell: async () => '4,120\r\n8,3\r\n99,5\r\nnoise\r\n'
    });

    assert.deepEqual([...counts], [[4, 120], [8, 3]]);
});

test('returns nothing when it cannot read or the OS is not supported', async () => {
    const failing = await readThreadCounts([1], {
        platform: 'win32',
        powershell: async () => {
            throw new Error('blocked');
        }
    });

    assert.equal(failing.size, 0);
    assert.equal((await readThreadCounts([1], { platform: 'darwin' })).size, 0);
    assert.equal((await readThreadCounts([], { platform: 'linux' })).size, 0);
});
