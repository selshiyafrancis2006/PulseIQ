// Creates the secrets a first start needs. Safe when several instances start
// together on the same volume: the file is created once and everyone reads it.
const crypto = require('crypto');
const fs = require('fs');

const generators = {
    JWT_SECRET: () => crypto.randomBytes(48).toString('hex'),
    NOTIFICATION_ENCRYPTION_KEY: () => crypto.randomBytes(32).toString('base64')
};

function read(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
        // Only a missing file means "first start". Replacing a damaged one
        // would make the stored webhook addresses unreadable.
        if (error.code !== 'ENOENT') throw error;
        return null;
    }
}

// Fills env from the file, generating what neither has. Values already in env win.
function loadSecrets(file, env = process.env) {
    const needed = Object.keys(generators).filter((name) => !env[name]);

    if (!needed.length) return;

    let saved = read(file);

    if (!saved || needed.some((name) => !saved[name])) {
        const next = { ...saved };

        for (const name of needed) next[name] ||= generators[name]();

        const temporary = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
        fs.writeFileSync(temporary, JSON.stringify(next), { mode: 0o600 });

        try {
            // link() fails if the file exists, so the first instance wins.
            if (saved) fs.renameSync(temporary, file);
            else fs.linkSync(temporary, file);
        } catch (error) {
            if (error.code !== 'EEXIST') throw error;
        } finally {
            fs.rmSync(temporary, { force: true });
        }

        saved = read(file);
    }

    for (const name of needed) env[name] = saved[name];
}

module.exports = { loadSecrets };
