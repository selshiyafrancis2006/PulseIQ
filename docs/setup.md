# Configuration and upgrading

Every setting is listed with its default in [backend/.env.example](../backend/.env.example) and [agent/.env.example](../agent/.env.example).

## Upgrading an existing database

A new database is created from `backend/init.sql`. For an existing one, apply the files you have not run yet from `backend/migrations/`, in name order, before starting the new backend:

```bash
psql -h localhost -p 5433 -U postgres -d pulseiq -f backend/migrations/<file>.sql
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
