# Production deployment

Follow this on a Linux server with Docker and Compose 2.24.4 or newer.

## 1. Domain and DNS

Create an `A` record for the name you want, for example `monitor.example.com`, pointing at the server's public IPv4 address. Add an `AAAA` record only if the server is reachable over IPv6. Check it before going on:

```bash
dig +short monitor.example.com
```

Open ports 80 and 443 in the firewall. Port 80 is needed to obtain the certificate.

## 2. Settings

In a `.env` next to `docker-compose.yml`, **before the first start**:

```env
DOMAIN=monitor.example.com
POSTGRES_PASSWORD=<a long random password>
```

`backend/.env` (optional) takes the settings in [backend/.env.example](../backend/.env.example), such as SMTP. Do not copy `DB_HOST` or `CORS_ORIGINS` from the example.

## 3. Start with HTTPS

```bash
docker compose -f docker-compose.yml -f docker-compose.https.yml up -d --build --wait
```

[Caddy](https://caddyserver.com) obtains a certificate, renews it and redirects HTTP to HTTPS. Port 8080 then listens on the server itself only. Register your account, then [turn off sign-up](setup.md#turning-off-sign-up).

Add `-f docker-compose.ha.yml` for [two backends](scaling.md), and set `APP_URL=https://monitor.example.com` in `backend/.env` so that both use it in email links.

To use your own nginx or Caddy instead, proxy to `127.0.0.1:8080`, pass WebSocket upgrades on `/ws`, send `X-Forwarded-For`, and see [behind an HTTPS proxy](setup.md#behind-an-https-proxy).

### TLS and cookies

- The Caddyfile (`deploy/caddy/Caddyfile`) sends `Strict-Transport-Security`, so browsers keep using HTTPS.
- PulseIQ sets **no cookies**. The sign-in token is kept in browser storage and sent in the `Authorization` header, so there are no `Secure` or `SameSite` cookie flags to configure. HTTPS is what protects the token in transit.
- Agents should use `BACKEND_URL=https://monitor.example.com/api/agent/metrics`.

## 4. Persistent data

| Volume | Holds | If lost |
| --- | --- | --- |
| `pgdata` | All PulseIQ data | Everything is gone |
| `secrets` | Generated keys | Sessions end; saved webhook addresses cannot be read |
| `agentdata` | Unsent samples, log positions | Some samples or log lines are missed or repeated |
| `caddydata` | TLS certificates | Requested again; authorities limit how often |

Volume names start with the project folder's name (`docker volume ls`). Renaming the folder starts empty volumes. `docker compose down` keeps volumes; **`docker compose down -v` deletes them**. Set up [backups](backup.md) on day one.

## 5. Health checks

| Check | Meaning |
| --- | --- |
| `GET /health/live` (backend) | The process is running |
| `GET /ready` (backend) | It can reach the database and is not shutting down |
| `pg_isready` (db) | PostgreSQL accepts connections |
| Agent `healthcheck.js` | A sample was delivered recently |

`docker compose ps` shows the result of each, and `up --wait` fails if a service does not become healthy. Also check the public address from somewhere else; a server cannot report that it is itself down.

## 6. Monitoring PulseIQ itself

Set `PROMETHEUS_METRICS_TOKEN` in `backend/.env`. `GET /metrics` on each backend then reports:

- **Database:** `pulseiq_db_size_bytes`, `pulseiq_db_connections`, `pulseiq_db_max_connections`, `pulseiq_db_pool_*`
- **Backend:** `pulseiq_backend_resident_memory_bytes`, `_cpu_seconds`, `_uptime_seconds`
- **Jobs:** `pulseiq_metric_rollup_healthy`, `pulseiq_notifications_pending`

`deploy/prometheus/` has an example scrape configuration and alert rules. Scrape each instance directly; nginx does not expose `/metrics`.

**Agents:** with `CUSTOM_METRICS_ENABLED=true`, each sends `agent_memory_rss_bytes`, `agent_cpu_percent` and `agent_queue_depth`. A queue that keeps growing means the agent cannot reach PulseIQ.

## 7. Logs

Docker installations write one JSON object per line (`LOG_FORMAT=json`), rotated at 5 files of 10 MB per service.

```bash
docker compose logs backend
```

Every response has an `X-Request-ID` header, and the log lines written while handling that request carry the same `request_id`. nginx creates the ID. To follow one request:

```bash
docker compose logs backend | grep <request id>
```

## Troubleshooting

| Symptom | Look at |
| --- | --- |
| No certificate | DNS, ports 80 and 443, `docker compose ... logs caddy` |
| Backend `unhealthy` | `logs backend`; usually the database password |
| Changed `POSTGRES_PASSWORD` has no effect | It applies when the database volume is first created |
| Everyone hits the sign-in limit together | `TRUSTED_PROXY`, see [setup](setup.md#behind-an-https-proxy) |
| Live charts do not update | Your proxy must pass WebSocket upgrades on `/ws` |
