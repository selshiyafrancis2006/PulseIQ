// Entry point for Docker Compose. Fills in what a first run needs, so that
// `docker compose up` works without editing any file. Values from backend/.env
// always win.
const path = require('path');
const { loadSecrets } = require('./secrets');

loadSecrets(path.join(process.env.SECRETS_DIR || '/data', 'secrets.json'));

process.env.NODE_ENV ||= 'production';
process.env.LOG_FORMAT ||= 'json';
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
