# Running more than one backend

```mermaid
flowchart LR
    B[Browsers and agents] --> NG[nginx]
    NG --> A[backend]
    NG --> C[backend2]
    A <--> DB[(PostgreSQL)]
    C <--> DB
```

```bash
docker compose -f docker-compose.yml -f docker-compose.ha.yml up -d --build
```

Use both `-f` options for later commands too (`logs`, `down`, ...). Needs Docker Compose 2.24.4 or newer.

## What is shared, and how

| State | How instances share it |
| --- | --- |
| Sessions | Signed tokens, checked against `users.session_version` |
| Rate limits | `rate_limit_hits` table |
| Live updates, closing sockets, status page cache | PostgreSQL `LISTEN`/`NOTIFY` |
| Secrets (Docker) | One file on the `secrets` volume, created once |
| Database migrations | Advisory lock: one instance applies them |

## Background jobs

| Work | How it is not done twice |
| --- | --- |
| Uptime and API test checks | Due rows are claimed with `FOR UPDATE SKIP LOCKED`; instances share the load |
| Alert notifications, status page email, anomaly notices | Claimed with a lease |
| Rollups, baselines, retention, no-data, log, APM, host and service alerts | One instance per schedule tick: advisory lock plus `job_leases` |
| Alerts raised by agent samples | Row locks on the alert rules |

`backend/tests/scaling.cluster.integration.test.js` starts two real processes against one database and checks sign-in, shared limits, live updates, concurrent ingestion and alerting, clean shutdown and lock release after a kill.

## When an instance stops

On `SIGTERM` it stops taking connections, finishes open requests and running jobs (up to `SHUTDOWN_TIMEOUT_MS`, 20 seconds), and tells browsers to reconnect. nginx sends requests that cannot connect to the other instance.

If it is killed:

- PostgreSQL frees its job locks, and the next tick runs elsewhere. A tick interrupted halfway is not repeated; the following one covers it, except for daily cleanup, which waits for the next day.
- A monitor check or notification it had claimed is retried after the 120-second lease.
- Requests it was handling fail. Agents keep unsent samples and send them again; `sample_id` stops duplicates.

## Updating without stopping the service

```bash
export FILES="-f docker-compose.yml -f docker-compose.ha.yml"
git pull
docker compose $FILES build
docker compose $FILES up -d --no-deps --wait backend2
docker compose $FILES up -d --no-deps --wait backend
docker compose $FILES up -d --wait
```

This is only safe when the new version's migrations still work with the old code. Check the release, and back up first.

## Database connections

Each instance can open `DB_POOL_MAX` (10) connections, up to 20 for job locks, 12 for API test locks and 1 listener: at most 43, usually far fewer. PostgreSQL allows 100 by default, enough for two instances. For more, raise `max_connections` or lower `DB_POOL_MAX`, and watch `pulseiq_db_connections`.

## Limits

- **PostgreSQL is still a single point of failure.** Replication and failover are not included.
- Both instances run on one machine here, so this covers a failed process, not a failed server. On several servers, give them the same database, `JWT_SECRET`, `NOTIFICATION_ENCRYPTION_KEY` (and `API_TEST_ENCRYPTION_KEY` if set) and put a load balancer in front.
- Notifications are delivered **at least once**: a crash just after sending can send one again.
- If the rate limit table cannot be reached, requests are let through.
- `UPTIME_MAX_CONCURRENT_MONITORS` applies per instance.
- All instances need roughly synchronised clocks (NTP).

## Measured whole-system throughput

`backend/scripts/benchmarkScale.js` starts the real server, registers hosts and
sends samples over HTTP as agents do, with the default alert rules in place.

One run on **1 CPU and 3.9 GB**, with the server, PostgreSQL 16 and the load
generator all on that machine, 45 s per step, one sample per host every 5 s:

| Load | Offered/s | Stored/s | p50 ms | p95 ms | p99 ms | Failed |
|---|---|---|---|---|---|---|
| 100 hosts | 20 | 20.0 | 8 | 16 | 31 | 0 |
| 500 hosts | 100 | 100.0 | 108 | 847 | 1050 | 0 |
| 1000 hosts | 200 | 119.4 | 20698 | 23018 | 23127 | 1082 (HTTP 500) |
| 50 requests at once | - | 134.5 | 364 | 429 | 540 | 0 |

So on that machine one backend handles **500 hosts (100 samples/s)** and tops
out near 130 samples/s. It does not handle 1000 hosts at 5 s. These are metric
samples only: logs, APM spans, process snapshots, many open dashboards and a
long history of stored rows all cost extra and were not measured. Measure your
own hardware:

```bash
createdb pulseiq_bench
psql -d pulseiq_bench -f backend/init.sql
cd backend && DB_NAME=pulseiq_bench npm run benchmark:scale -- --hosts 100,500,1000 --seconds 60
```

Agents behind one public IP address share `AGENT_IP_RATE_LIMIT` (default 600 a
minute, which is at most 50 hosts at 5 s). Raise it for larger sites.
