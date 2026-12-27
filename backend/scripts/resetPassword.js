// Prints a reset link, for servers without email.
//   node scripts/resetPassword.js you@example.com
const pool = require('../src/config/db');
const { createResetLink, findUsers } = require('../src/services/passwordReset.service');
const { publicAppUrl } = require('../src/utils/publicAppUrl');

// Under Docker Compose only the server process is given a default address.
if (!process.env.APP_URL && !process.env.CORS_ORIGINS && process.env.WEB_PORT) {
    process.env.APP_URL = `http://localhost:${process.env.WEB_PORT}`;
}

async function main() {
    const [email] = process.argv.slice(2);
    if (!email) throw new Error('Usage: node scripts/resetPassword.js <email>');
    if (!publicAppUrl()) throw new Error('Set APP_URL to the address of the web app.');

    const users = await findUsers(email);
    if (!users.length) throw new Error(`No account for ${email}`);

    for (const user of users) {
        console.log(`${user.email}: ${await createResetLink(user.id)}`);
    }
}

main()
    .catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    })
    .finally(() => pool.end());
