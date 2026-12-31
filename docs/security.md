# Sign-in and account separation

## Browser sessions

The web app keeps the 7-day login token in an `httpOnly`, `SameSite=Strict`
cookie, so scripts on the page cannot read it. Changes made with the cookie must
also carry the `X-PulseIQ-Session` header. API clients can keep using
`Authorization: Bearer <token>`.

The web app and the API must be on the same site (the same host, or subdomains
of one domain). Behind HTTPS, set `APP_URL` to the `https://` address so the
cookie is marked `Secure`. Upgrading signs everyone out once.

## Two-factor sign-in

Each person turns it on under **Configuration → Account**. Sign-in then also
needs a code from an authenticator app, or one of 8 single-use recovery codes.
If both are lost, an operator can run:

```bash
docker compose exec backend node scripts/disableTwoFactor.js person@example.com
```

## Separation in the database

Signed-in requests run as the PostgreSQL role `pulseiq_tenant`, and row level
security hides other accounts' rows even from a query with no owner filter.

It does **not** cover agent ingestion (API key), background jobs, public status
pages or the live WebSocket, which run as the database owner, and it does not
cover the `users` table. The database user needs the right to create the role
(the default in Docker Compose); otherwise create it first as an administrator,
or set `DB_ROW_SECURITY=false`. After adding a table that belongs to an account,
add a migration that repeats `20270107_row_level_security.sql`.
