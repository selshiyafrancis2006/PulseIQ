# PulseIQ

[![CI](https://github.com/selshiyafrancis2006/PulseIQ/actions/workflows/ci.yml/badge.svg)](https://github.com/selshiyafrancis2006/PulseIQ/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

Open source, self-hosted monitoring for small teams: servers, websites, applications and logs, with alerts and a public status page.

![Screens from PulseIQ with sample data](docs/images/walkthrough.gif)

## Features

- **Hosts:** CPU, memory, disk, network, swap and load from a lightweight agent, live over WebSocket, plus [processes](docs/processes.md) and custom metrics.
- **Uptime:** HTTP, TCP, DNS, SSL certificate and heartbeat checks, and multi-step [API tests](docs/api-tests.md).
- **APM:** per-route latency and errors, and traces, for Node.js/Express apps ([APM](docs/APM.md), [tracing](docs/apm-tracing.md)).
- **Logs:** ingestion, field search, live tail, patterns and log alerts ([logs](docs/logs.md)).
- **Alerting:** [thresholds](docs/alert-thresholds.md), [anomaly detection](docs/anomaly-detection.md), [history](docs/alert-history.md), [maintenance windows](docs/maintenance.md) and email, Slack or webhook channels.
- **Sharing:** custom dashboards, [service health](docs/service-health.md) and a [public status page](docs/status-page.md).

## Quick start

Needs Docker with Compose 2.24 or newer.

```bash
git clone https://github.com/selshiyafrancis2006/PulseIQ.git
cd PulseIQ
docker compose up -d --build
```

Open <http://localhost:8080> and register. No `.env` file is needed: secrets are generated on first start and kept in a Docker volume. These defaults are for your own machine. Before exposing PulseIQ to a network, set `POSTGRES_PASSWORD` in a `.env` next to `docker-compose.yml` **before the first start**, and put HTTPS in front. After registering, you can [turn off sign-up](docs/setup.md#turning-off-sign-up).

### Try it with sample data

```bash
docker compose exec backend node scripts/seedDemo.js          # demo@pulseiq.local / pulseiq-demo
docker compose exec backend node scripts/seedDemo.js --live   # keep the demo hosts reporting
```

The sample status page is at <http://localhost:8080/status/demo>. Do not create this account, with its published password, on a server others can reach; set `DEMO_PASSWORD` to use your own.

### Monitor a server

In **Hosts**, add a host and copy its API key into `agent/.env` (see `agent/.env.example`):

```bash
docker compose --profile agent up -d --build
```

The agent in Docker reports on its container environment. To measure a real machine, run it directly there: `cd agent && npm install && node collector.js`, with `BACKEND_URL` pointing at `http://<your-server>:8080/api/agent/metrics`.

## Screenshots

| Overview | Uptime |
| --- | --- |
| ![Overview dashboard](docs/images/dashboard.png) | ![Uptime monitors](docs/images/uptime.png) |
| **Metrics** | **Public status page** |
| ![Metrics explorer](docs/images/metrics.png) | ![Status page](docs/images/status-page.png) |

## Architecture

```mermaid
flowchart LR
    subgraph Servers you monitor
        AG[Agent<br/>metrics, processes, logs]
        APP[Your Node.js app<br/>APM middleware]
    end
    UI[Browser<br/>React app]
    VIS[Status page visitors]
    NG[nginx<br/>static files and proxy]
    subgraph Backend[Node.js backend]
        API[REST API and WebSocket]
        JOBS[Scheduled jobs<br/>uptime, rollups, anomalies, retries]
    end
    DB[(PostgreSQL)]
    OUT[Email, Slack, webhooks]
    SITE[Monitored URLs, TCP ports, DNS]

    AG -- API key --> NG
    APP -- API key --> NG
    UI -- JWT --> NG
    VIS -- no login --> NG
    NG --> API
    API <--> DB
    JOBS <--> DB
    JOBS --> SITE
    JOBS --> OUT
    API -. live updates .-> UI
```

## Design decisions

- **Rollups:** raw metrics for 3 days, 5-minute summaries for 8, hourly for 90, rebuilt safely with upserts.
- **Alert delivery:** an outbox written in the same transaction as the alert, with leased claims and exponential backoff.
- **Isolation:** every user's data is filtered by owner in the application's queries; agents use hashed per-host keys.
- **One or more backends:** PostgreSQL carries the shared state, so no extra service is needed ([scaling](docs/scaling.md)).

Reasons and limits: [docs/design-decisions.md](docs/design-decisions.md).

## Tech stack

React, Vite, Tailwind CSS, Chart.js and Recharts · Node.js, Express and `ws` · PostgreSQL · Docker and nginx · Jest, Vitest and Playwright.

## Development

Needs Node.js 22 and PostgreSQL 15. Create a database, copy `backend/.env.example` to `backend/.env`, and run `npm run migrate` in `backend`. For local work set `NODE_ENV=development`, `DB_HOST=localhost`, your database port and password, and `CORS_ORIGINS=http://localhost:5173`.

```bash
cd backend  && npm install && node server.js   # http://localhost:5000
cd frontend && npm install && npm run dev      # http://localhost:5173
```

To run only the database in Docker: `docker compose up -d db` (port 5433).

Tests use a separate database whose name ends in `_test`:

```bash
cd backend  && npm test
cd frontend && npm test && npm run test:e2e
cd agent    && npm test
```

```
agent/     collector, APM middleware, Node logger
backend/   src/{routes,controllers,services,jobs,middleware}, init.sql, migrations/, tests/
frontend/  src/{pages,components,utils}, e2e/
shared/    definitions used by both sides
docs/      feature guides and design notes
```

## Running in production

- [Deployment](docs/deployment.md): domain, HTTPS, volumes, health, monitoring and logs
- [Scaling](docs/scaling.md): two backend instances
- [Backup and restore](docs/backup.md) and [disaster recovery](docs/disaster-recovery.md)

Problems installing: [troubleshooting](docs/troubleshooting.md).

Settings, SMTP, private monitor targets, Prometheus export and upgrades: [docs/setup.md](docs/setup.md).

## License

[MIT](LICENSE)

## Security and scale

- [Sign-in, two-factor and account separation](docs/security.md)
- [Measured throughput and how to scale](docs/scaling.md)
