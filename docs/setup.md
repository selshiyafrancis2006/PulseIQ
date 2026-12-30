# Configuration and upgrading

Every setting is listed with its default in [backend/.env.example](../backend/.env.example) and [agent/.env.example](../agent/.env.example).

## Upgrading an existing database

Docker Compose applies new migrations when the backend starts. Without Docker, run this before starting the new backend:

```bash
cd backend && npm run migrate
```

A new database gets `init.sql`; an existing one gets only the files in `backend/migrations/` that are not yet recorded in `schema_migrations`. A database that is older than migration tracking and not up to date is refused: tell the runner the last file you applied yourself with `npm run migrate -- --baseline <file>`.

A new migration must sort after the existing files, and its tables and columns must also be added to `init.sql`.

## Team accounts

The account owner adds people under **Settings > Team**, choosing a temporary password that each member should change after signing in.

| Role | Can do |
| --- | --- |
| Viewer | Read everything the owner sees. Change only their own password. |
| Editor | Also add, change and delete monitoring items and settings. |

Only the owner manages the team. Removing a member ends their sessions. Deleting the owner account removes its members too.

Limits:

- Give access only to people you trust: viewers can read the monitoring data. Monitor request header values and bodies are hidden from them.
- Acknowledgements and change history are recorded under the owner's account, not the member who acted.
- Edit controls are hidden from viewers, and the server refuses changes from them.

## Backups

See [backup and restore](backup.md).

## Turning off sign-up

Anyone who can reach PulseIQ can create an account. Once you have registered yours, add this to `backend/.env` and restart the backend (`docker compose up -d` with Docker):

```env
ALLOW_REGISTRATION=false
```

Existing accounts keep working.

## Behind an HTTPS proxy

Sign-in, registration, password reset and status page limits are counted per client address. Behind your own HTTPS proxy, every visitor seems to come from the proxy, so they would share one limit. Set the address the frontend container sees the proxy as, in the `.env` next to `docker-compose.yml`:

```env
TRUSTED_PROXY=172.18.0.1
```

For a proxy on the Docker host this is usually the gateway of the Compose network (`docker network inspect pulseiq_default`). A range such as `172.18.0.0/16` also works. The proxy must add `X-Forwarded-For`.

Set it only if nobody can reach port 8080 except through the proxy (block it in the firewall). Anyone connecting from a trusted address can fake their own address.

## Forgotten passwords

With SMTP and `APP_URL` set, the sign-in page emails a reset link. Without email, print one on the server:

```bash
docker compose exec backend node scripts/resetPassword.js you@example.com
```

## Prometheus Metrics Export

PulseIQ exposes a Prometheus-compatible endpoint at `GET /metrics`.

Configure `PROMETHEUS_METRICS_TOKEN` in the backend environment to enable it. Generate a strong secret using Node.js crypto.

**Security:** This is a platform-wide credential. It exposes host status and metrics across ALL tenants. Keep it exclusively in trusted server-side infrastructure. Never expose it in frontend code, browser requests, or public repositories. If unset, the endpoint returns HTTP 503.
## Metric query limits

- Raw samples are kept for 3 days, 5-minute rollups for 8 days and hourly rollups for 90 days.
- The 95th percentile (p95) is only available for ranges served from raw samples (up to 3 days). Rollups store average, minimum and maximum only, so older ranges cannot report p95 and the explorer says so instead of showing a wrong number.
- Custom metrics are stored raw only and are removed after the same 3-day window.

## Email Notifications (SMTP)

Email notifications require SMTP configuration in `backend/.env`:

```env
SMTP_HOST=
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=
SMTP_PASS=
SMTP_FROM=
```

- `SMTP_HOST`: SMTP server hostname.
- `SMTP_PORT`: SMTP server port (commonly 587 or 465).
- `SMTP_SECURE`: Set to `true` for implicit TLS, commonly port 465.
- `SMTP_USER` and `SMTP_PASS`: SMTP authentication credentials.
- `SMTP_FROM`: Sender email address.

Keep SMTP credentials private. Do not commit actual `.env` files to Git. Email delivery requires valid SMTP configuration.
## Private Monitor Targets
An HTTP monitor whose URL points to a blocked address is refused when you save it, including one meant to be checked only by agents.

By default, PulseIQ only allows monitors to target public IP addresses and public hostnames.

To allow monitoring private network targets, set this backend environment variable:

```env
PULSEIQ_ALLOW_PRIVATE_TARGETS=true
```

When enabled, PulseIQ permits:
- RFC1918 IPv4 private ranges (`10.0.0.0/8`, `172.16.0.0/12`, and `192.168.0.0/16`)
- IPv6 Unique Local Addresses (`fc00::/7`)
- Hostnames ending in `.local` or `.internal`

The following remain blocked, even when private targets are enabled:
- `localhost` and `.localhost` hostnames
- Loopback IP addresses (`127.0.0.0/8` and `::1`)
- Reserved and otherwise disallowed IP ranges
- Blocked hostname suffixes such as `.test` and `.invalid`

**Security warning:** Enabling private targets expands the destinations that monitors can access. Only enable this option in deployments where monitor creation is restricted to trusted users. Keep it disabled for public-facing deployments unless private-network monitoring is specifically required.
