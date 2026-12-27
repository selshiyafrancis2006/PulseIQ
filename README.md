# PulseIQ

Open source, self-hosted real-time system monitoring dashboard. Built as a free alternative to Datadog for small teams.

## What it does

- Collects CPU, memory, disk and network metrics every 5 seconds
- Detects anomalies using a moving average algorithm (flags 40%+ deviations)
- Pushes live alerts to the dashboard via WebSocket
- JWT-based authentication (register/login)

## Tech Stack

| Layer | Tech |
|---|---|
| Backend | Node.js + Express |
| Database | PostgreSQL |
| Real-time | WebSockets (ws) |
| Metrics | systeminformation |
| Frontend | React + Vite + Tailwind CSS + Chart.js |
| Auth | JWT + bcryptjs |

## Project Structure

```
pulseiq/
├── backend/
│   ├── server.js       # Express + WebSocket server
│   ├── db.js           # PostgreSQL connection
│   ├── collector.js    # Reads system metrics every 5s
│   ├── routes.js       # API routes
│   ├── anomaly.js      # Moving average anomaly detection
│   └── auth.js         # JWT login/register
└── frontend/
    └── src/
        ├── App.jsx         # Routing
        ├── Dashboard.jsx   # Live dashboard
        ├── Landing.jsx     # Landing page
        └── Login.jsx       # Login/register form
```

## Database Schema

Run these in your PostgreSQL database before starting:

```sql
CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) UNIQUE NOT NULL,
  password VARCHAR(255) NOT NULL,
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE metrics (
  id SERIAL PRIMARY KEY,
  cpu_usage FLOAT,
  memory_usage FLOAT,
  disk_usage FLOAT,
  network_in FLOAT,
  network_out FLOAT,
  timestamp TIMESTAMP DEFAULT NOW()
);

CREATE TABLE alerts (
  id SERIAL PRIMARY KEY,
  metric_name VARCHAR(50),
  metric_value FLOAT,
  average_value FLOAT,
  timestamp TIMESTAMP DEFAULT NOW()
);
```

## Environment Variables

Create a `.env` file inside the `backend/` folder:

```
DB_HOST=localhost
DB_USER=your_postgres_user
DB_PASSWORD=your_postgres_password
DB_NAME=pulseiq
DB_PORT=5432
JWT_SECRET=your_jwt_secret
PORT=5000
```

### Prometheus Metrics Export

PulseIQ exposes a Prometheus-compatible endpoint at `GET /metrics`.

Configure `PROMETHEUS_METRICS_TOKEN` in the backend environment to enable it. Generate a strong secret using Node.js crypto.

**Security:** This is a platform-wide credential. It exposes host status and metrics across ALL tenants. Keep it exclusively in trusted server-side infrastructure. Never expose it in frontend code, browser requests, or public repositories. If unset, the endpoint returns HTTP 503.
### Metric query limits

- Raw samples are kept for 3 days, 5-minute rollups for 8 days and hourly rollups for 90 days.
- The 95th percentile (p95) is only available for ranges served from raw samples (up to 3 days). Rollups store average, minimum and maximum only, so older ranges cannot report p95 and the explorer says so instead of showing a wrong number.
- Custom metrics are stored raw only and are removed after the same 3-day window.

### Email Notifications (SMTP)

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
### Private Monitor Targets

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


## Running Locally

**Backend**
```bash
cd backend
npm install
node server.js
```

**Frontend**
```bash
cd frontend
npm install
npm run dev
```

Frontend runs on `http://localhost:5173`, backend on `http://localhost:5000`.

## API Endpoints

| Method | Endpoint | Description |
|---|---|---|
| POST | /api/auth/register | Register a new user |
| POST | /api/auth/login | Login and get JWT token |
| GET | /api/metrics | Last 20 metric readings |
| GET | /api/metrics/latest | Most recent metric reading |
| GET | /api/alerts | Last 20 anomaly alerts |
| POST | /api/agent/processes | Agent sends its latest process snapshot (`x-api-key`) |
| GET | /api/hosts/:id/processes | Latest process snapshot of one host (JWT) |

## How Anomaly Detection Works

Every 5 seconds, after saving a metric, PulseIQ:
1. Fetches the last 10 readings of that metric from the database
2. Calculates their average
3. If the current value is more than 40% above the average, it saves an alert
4. The alert is pushed live to the dashboard via WebSocket

No external ML library. Pure math.

## Process Monitor

The **Processes** page shows what is running on a host: CPU, memory and the
state the operating system reports for each process. The agent collects the
list with `systeminformation`; the backend keeps only the latest snapshot per
host (it is a picture of "right now", not a history).

### Endpoints

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| POST | /api/agent/processes | `x-api-key` (the host's agent key) | Replace the host's snapshot. Returns `201` when stored and `200` with `stored: false` when it was an older snapshot than the one already saved. |
| GET | /api/hosts/:id/processes | JWT (owner of the host) | The latest snapshot. `404` for an unknown host or one that belongs to another user. |

The agent sends:

```json
{
  "collected_at": "2026-12-02T10:00:00.000Z",
  "interval_ms": 30000,
  "total_count": 187,
  "state_counts": { "running": 2, "sleeping": 180, "unknown": 5 },
  "cpu_cores": 8,
  "processes": [
    {
      "pid": 1234, "name": "node", "cpu": 12.5, "memory_mb": 210, "state": "running",
      "ppid": 1, "user": "deploy", "started_at": "2026-12-02T08:00:00.000Z",
      "threads": 11, "command": null
    }
  ],
  "groups": [
    { "name": "chrome", "count": 30, "cpu": 21.4, "memory_mb": 3100, "processes": [] }
  ]
}
```

`GET /api/hosts/:id/processes` returns the same data with `memory` (MB) and
`status` (the OS state, lower case) on each process. `interval_ms`,
`total_count` and `state_counts` are `null` for a host whose agent is too old
to send them.

### Top-N behaviour

A host can have thousands of processes, so the agent does not send all of
them. It sends the 15 busiest by CPU and the 15 largest by memory (without
duplicates, so at most 30), and the backend stores at most 50 entries. The
totals are different: `total_count` and `state_counts` are counted by the agent
over **every** process on the host, so the "Total Processes" and "Running"
cards are the host's real numbers and not the size of the list. The table, its
search and the "Highest CPU / Memory" cards only cover the listed processes.

### Detail fields

Open a row on the Processes page to see the parent PID, user, start time,
thread count and command. A field the OS does not provide shows as `—`: the
user is not available on Windows, and thread counts are read only on Linux and
Windows.

Command lines (or paths) are **not sent unless** `PROCESS_COMMAND_ENABLED=true`
is set on the agent. When it is, the agent masks obvious secrets (password and
token flags, URL credentials, bearer headers, known token formats, long random
strings) and cuts the text to 300 characters. Masking is a best effort and
cannot catch every secret.

### Grouping by name

The agent adds up CPU and memory by process name over **every** process, then
sends the 15 busiest names by CPU and the 15 largest by memory, each with up to
5 of its processes. Group memory is the sum of resident sizes, so memory shared
between processes is counted once per process.

### CPU percentages

CPU is a share of the whole host: 100% means every core is busy. macOS and BSD
report per-core percentages, so the agent divides them by the core count.

### Live updates

The page opens the WebSocket with `channel=processes` and gets
`{"type":"processes","host_id":…,"collected_at":…}` when a new snapshot is
saved, then reloads it. While connected it also polls every 60 seconds (or the
agent interval if longer); otherwise it polls at the agent interval.

`/processes?host=ID` opens a given host. The host page links there from its
"Top processes" card. The status filter, sort and grouping are remembered in
the browser.

### Process status

Status is the state the operating system reports (`running`, `sleeping`,
`idle`, `blocked`, `stopped`, `zombie`; anything else is `other`). It is never
derived from CPU use. On Windows `systeminformation` usually cannot read a
per-process state, so most processes there show as `Unknown`; the page says so
instead of guessing.

### Stale lists and offline hosts

A list is marked stale once it is more than three reporting intervals old
(90 seconds for the default 30 second interval; the agent sends its interval
with every snapshot, and 30 seconds is assumed for older agents). If the host
itself is offline (the same status as on the Hosts page) the page says so.

### Agent setting

| Variable | Default | Description |
|---|---|---|
| `PROCESS_INTERVAL_MS` | `30000` | How often the agent sends the process list. `0` turns process reporting off. Values below `5000` are raised to `5000`; an empty or invalid value uses the default. |
| `PROCESS_COMMAND_ENABLED` | `false` | Also send each reported process's command line or path, with obvious secrets masked. |

### Upgrading an existing database

Run the migration once. It is safe to re-run, and snapshots from older agents
keep working:

```bash
psql -h localhost -U <db_user> -d pulseiq -f backend/migrations/20261206_host_process_totals.sql
psql -h localhost -U <db_user> -d pulseiq -f backend/migrations/20261207_host_process_depth.sql
```

Run the second migration **before** starting the new backend. Then restart the
agent so it sends the totals, states, interval, detail fields and groups.

## API Tests

Multi-step HTTP checks (page: **API Tests**). A test has 1 to 10 steps that run in order and stop at the first failure.

### Steps

```json
[
  {
    "name": "Login",
    "method": "POST",
    "url": "https://api.example.com/login",
    "body": { "user": "monitor", "password": "{{PASSWORD}}" },
    "extract": { "token": "data.token" }
  },
  {
    "method": "GET",
    "url": "https://api.example.com/me",
    "headers": { "Authorization": "Bearer {{token}}" },
    "timeout_ms": 5000,
    "assertions": {
      "status": { "min": 200, "max": 299 },
      "max_response_time_ms": 800,
      "headers_contain": { "content-type": "json" },
      "body": { "data.active": true },
      "body_exists": { "data.id": true }
    }
  }
]
```

| Assertion | Passes when |
| --- | --- |
| `status` | The status equals a number, or is inside `{ "min", "max" }`. Without it, only 2xx passes. |
| `max_response_time_ms` | The response took no longer than this. |
| `headers`, `headers_contain`, `headers_exist` | A response header equals a string, contains it, or is present (`true`) or absent (`false`). Names ignore case. |
| `body` | A JSON field (dot path) deeply equals the value. |
| `body_contains` | A string field contains the text, or an array field contains the element. |
| `body_exists` | A JSON field is present (`true`) or absent (`false`). |
| `text_contains` | The raw response text contains the string. |

Unknown fields are rejected. `{{name}}` inserts an extracted value or a secret variable. Secret variables are stored encrypted (`API_TEST_ENCRYPTION_KEY`, falling back to `NOTIFICATION_ENCRYPTION_KEY`) and are never returned. Header and body values are never saved in run results.

### Schedules and alerts

- Each test can run every 60 seconds to 24 hours, and can be switched off at any time.
- After the chosen number of failed scheduled runs in a row, one failure message goes to all of your active notification channels. The next passing run sends one recovery message.
- Account-wide maintenance windows (no monitor selected) mute messages. A failure that continues past the window is reported after it ends; one that recovers inside it is never reported.
- A message that no channel accepts is retried after the next scheduled run.
- Manual runs never send messages. A scheduled run is skipped while the same test is already running.

### Limits and history

| Setting | Default |
| --- | --- |
| `API_TEST_SCHEDULER_CONCURRENCY` (1 to 5) | 3 |
| `API_TEST_MAX_PER_USER` | 50 |
| `API_TEST_RUN_LIMIT_PER_MINUTE` (manual runs) | 10 |
| `API_TEST_RUN_RETENTION_DAYS` | 30 |
| `API_TEST_MAX_RUNS_PER_TEST` | 200 |

A step may take up to 30 seconds and a whole run up to 60 seconds. Pass rate and duration trends come from hourly totals kept for 90 days, so they are not affected by the run history cap.

### Endpoints

All require a JWT. Base path: `/api/api-tests`.

| Method and path | Purpose |
| --- | --- |
| `GET /`, `POST /` | List or create tests |
| `GET /:id`, `PATCH /:id`, `DELETE /:id` | Read, update or delete a test |
| `POST /:id/run` | Run now |
| `GET /:id/runs?limit=&before=` | Run history, newest first |
| `GET /:id/trends?range=24h\|7d\|30d` | Pass rate and duration over time |

Schedule fields accepted on create and update: `schedule_enabled`, `interval_seconds`, `notify_enabled`, `failure_threshold`.

### Upgrading an existing database

```bash
psql -d <database> -f backend/migrations/20261213_api_test_secrets_and_history.sql
psql -d <database> -f backend/migrations/20261214_api_test_scheduling.sql
```

## Public status page

Set it up on the **Status page** screen: public names, groups and order for
services, a custom address (`/status/your-name`), a private preview, incidents
and 90-day uptime (UTC days, maintenance excluded).

For an existing database, run this before starting the new backend:

```bash
psql -h localhost -U <db_user> -d pulseiq -f backend/migrations/20261230_status_page_tier2.sql
```

## Roadmap

- [x] System metrics collection
- [x] Anomaly detection + alerts
- [x] Live WebSocket dashboard
- [x] JWT authentication
- [ ] Log collection + search
- [x] Process monitor (per-process CPU/memory)
- [ ] Multi-server support
- [ ] Custom dashboards
- [ ] Docker + Railway deployment

## License

MIT


## Maintenance windows: upgrading

Apply this migration to an existing database **before** starting the new backend:

```bash
psql -h localhost -U <db_user> -d pulseiq -f backend/migrations/20261219_process_alert_maintenance.sql
```

See [docs/maintenance.md](docs/maintenance.md) for how maintenance windows work and how to upgrade an existing database (including `20261220_maintenance_hosts_and_schedules.sql`).

## Request logs

The Logs page shows the backend's requests, filtered and paged on the server
(`GET /api/logs`, 100 rows by default and 500 at most; `GET /api/logs/count`).

- Logs are kept for `LOG_RETENTION_DAYS` (default 7; `0` keeps them forever).
- Successful, fast polling requests are not logged. Set
  `LOG_POLLING_REQUESTS=true` to log them.
- Secret-looking query parameters are redacted before a request is stored.

Apply this migration to an existing database, then restart the backend:

```
psql -h localhost -U <db_user> -d pulseiq -f backend/migrations/20261225_logs_pagination_index.sql
```

### Sending your own logs

For an existing database, first run
`backend/migrations/20261226_logs_ingestion.sql`, then restart the backend.

**Files.** Set `LOG_FILES` for the agent, for example
`LOG_FILES=api=/var/log/myapp/api.log`. It follows rotation (rename or
truncate), resumes after a restart and retries while the backend is down. Files
must be UTF-8 (Windows PowerShell 5 writes UTF-16 by default). Each line is one
event, so a stack trace in plain text becomes several.

**Node.js apps.** Copy `agent/pulseiq-logger.js` and `agent/log-redaction.js`
into the app:

```js
const { createLogger } = require('./pulseiq-logger');
const log = createLogger({ service: 'checkout-api' }); // PULSEIQ_BACKEND_URL, PULSEIQ_API_KEY
log.error('payment failed', { order_id: 42 });
await log.shutdown(); // before exit
```

**HTTP API.** `POST /api/agent/logs` with the host key in `x-api-key`:

```json
{ "logs": [{ "message": "payment failed", "level": "ERROR",
  "timestamp": "2026-12-27T08:00:00Z", "service": "checkout-api",
  "attributes": { "order_id": 42 }, "trace_id": "32 hex characters",
  "event_id": "optional UUID; resending it stores the event once" }] }
```

Limits: 500 events and 1 MB per request, 60 requests a minute per host
(`LOG_INGEST_REQUESTS_PER_MINUTE`), messages cut at 8000 characters and
attributes over 8 KB replaced. Events older than the retention period are
rejected. Secrets are redacted on a best-effort basis.

### Searching logs

The search box matches message, service, source and endpoint. It also accepts
field filters, combined with AND:

| Filter | Matches |
| --- | --- |
| `status_code:500`, `status_code:5xx`, `status_code:>=400` | HTTP status |
| `duration:>500` | Response time in ms |
| `method:POST`, `level:error`, `trace_id:…`, `ip:…` | Exact value |
| `endpoint:/api`, `service:api`, `source:file`, `host:web` | Part of the value |
| `@order_id:42`, `@user.id:7` | An attribute (exact, case-sensitive) |

Quote values with spaces: `@customer:"Ada L"`. Other words are searched as one
phrase. Filters are kept in the page URL, so a search can be shared. Drag across
the volume chart to zoom into a time window; Back undoes it.

Live tail, log alerts, error patterns, export and the search benchmark are
described in [docs/logs.md](docs/logs.md). On an existing database also run
`backend/migrations/20261227_logs_search_alerts.sql`.
