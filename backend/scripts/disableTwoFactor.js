// For an operator, when someone has lost both their phone and recovery codes:
//   node scripts/disableTwoFactor.js person@example.com
const pool = require('../src/config/db');

(async () => {
    const email = String(process.argv[2] || '').trim().toLowerCase();
    if (!email) throw new Error('Usage: node scripts/disableTwoFactor.js <email>');

    const { rowCount } = await pool.query(
        `UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL,
             totp_last_step = NULL, totp_recovery_hashes = NULL
         WHERE LOWER(BTRIM(email)) = $1`,
        [email]
    );
    console.log(rowCount ? 'Two-factor sign-in turned off.' : 'No account with that email.');
})()
    .catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    })
    .finally(() => pool.end());
