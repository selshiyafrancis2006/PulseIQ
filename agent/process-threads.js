// systeminformation does not report thread counts, so they are read from the
// operating system directly: /proc on Linux and CIM on Windows. Other systems
// report none. A failure only means the thread count is left out.

const fs = require('node:fs/promises');
const { execFile } = require('node:child_process');

const WINDOWS_TIMEOUT_MS = 10000;
const WINDOWS_COMMAND =
    // single quotes only, so nothing needs escaping on the Windows command line
    "Get-CimInstance Win32_Process | ForEach-Object { '{0},{1}' -f $_.ProcessId, $_.ThreadCount }";

function runPowerShell(command) {
    return new Promise((resolve, reject) => {
        execFile(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-Command', command],
            { timeout: WINDOWS_TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
            (error, stdout) => (error ? reject(error) : resolve(String(stdout)))
        );
    });
}

// Returns a Map of pid -> thread count for as many of `pids` as can be read.
async function readThreadCounts(
    pids,
    {
        platform = process.platform,
        readFile = fs.readFile,
        powershell = runPowerShell
    } = {}
) {
    const counts = new Map();
    const wanted = new Set(pids);

    if (wanted.size === 0) return counts;

    try {
        if (platform === 'linux') {
            await Promise.all(
                [...wanted].map(async (pid) => {
                    try {
                        const status = await readFile(`/proc/${pid}/status`, 'utf8');
                        const match = /^Threads:\s+(\d+)/m.exec(status);

                        if (match) counts.set(pid, Number(match[1]));
                    } catch {
                        // the process has already exited
                    }
                })
            );
        } else if (platform === 'win32') {
            const output = await powershell(WINDOWS_COMMAND);

            for (const line of output.split(/\r?\n/)) {
                const [pid, threads] = line.trim().split(',').map(Number);

                if (wanted.has(pid) && threads > 0) counts.set(pid, threads);
            }
        }
    } catch {
        return counts;
    }

    return counts;
}

module.exports = { readThreadCounts };
