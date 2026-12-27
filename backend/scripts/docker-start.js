// Entry point for Docker Compose. Fills in what a first run needs, so that
// `docker compose up` works without editing any file. Values from backend/.env
// always win.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const FILE = path.join(process.env.SECRETS_DIR || '/data', 'secrets.json');

let saved = {};
try {
    saved = JSON.parse(fs.readFileSync(FILE, 'utf8'));
} catch (err) {
    // Only a missing file means "first start". Replacing a damaged one would
    // make the stored webhook addresses unreadable.
    if (err.code !== 'ENOENT') throw err;
}

const generators = {
    JWT_SECRET: () => crypto.randomBytes(48).toString('hex'),
    NOTIFICATION_ENCRYPTION_KEY: () => crypto.randomBytes(32).toString('base64')
};

let changed = false;
for (const [name, generate] of Object.entries(generators)) {
    if (process.env[name]) continue;
    if (!saved[name]) {
        saved[name] = generate();
        changed = true;
    }
    process.env[name] = saved[name];
}
if (changed) fs.writeFileSync(FILE, JSON.stringify(saved), { mode: 0o600 });

process.env.NODE_ENV ||= 'production';
// Requests arrive through the nginx container.
process.env.TRUST_PROXY ||= '1';
process.env.APP_URL ||= `http://localhost:${process.env.WEB_PORT || 8080}`;

require('./migrate')
    .run()
    .then(() => require('../server'))
    .catch((error) => {
        console.error(error.message);
        process.exit(1);
    });
