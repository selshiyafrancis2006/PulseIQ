# Design decisions

How the main parts work, why, and where they stop.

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

One backend process serves the API, the WebSocket and the scheduled jobs, and PostgreSQL is the only stateful service. That keeps self-hosting simple. The cost: WebSocket notices, rate limits and the status page cache live in memory, so PulseIQ is designed for **one backend instance**.

## Metric rollups

| Data | Kept for | Built |
| --- | --- | --- |
| Raw samples | 3 days | as agents report |
| 5-minute rollups | 8 days | every 5 minutes, from raw |
| Hourly rollups | 90 days | hourly, from 5-minute rollups |

- **Why:** a sample every 5 seconds is about 17,000 rows per host per day. Long ranges read a few hundred summary rows instead.
- **Safe to repeat:** rollups are upserts (`ON CONFLICT ... DO UPDATE`) and run under a database lock, so a re-run or an overlapping run does not double count.
- **Late data:** each run looks back at least 2 hours. Samples that arrive later than that may be missing from the rollups.
- **Trade-off:** a percentile cannot be rebuilt from averages, so p95 for host metrics is only offered while raw samples exist.

## Alert delivery and retries

Host-metric, uptime, log, APM and service-group alerts use a **transactional outbox**: the message is inserted in the same transaction as the alert change, so there is never an alert without its message or a message for a rolled-back alert.

- A worker claims due rows with `FOR UPDATE SKIP LOCKED` and a 120-second lease. If it crashes, the row becomes due again.
- Retries wait 30 seconds, doubling up to 15 minutes, for 6 attempts. Only the channels that failed are retried.
- Messages in the same group are sent in order, so "recovered" does not overtake "triggered".
- Delivery is **at least once**: a crash after sending but before marking the row can send a duplicate.

Uptime messages are ordered per monitor, so while one channel is failing, the next message of the same kind waits for the retries to finish.

## Multi-user data isolation

- Sign-in returns a JWT. Each request also checks the user's session version, so changing the password ends old sessions.
- Records belong to a user (hosts, monitors, pages and so on), and queries filter by the signed-in user's ID. Another user's record is reported as not found.
- Agents use a per-host API key, stored as a SHA-256 hash. The keys are random, so a slow password hash would add nothing.
- Public status pages return only chosen fields, using public names.

**Current limit:** isolation is enforced by the application's queries, not by PostgreSQL row-level security. A missed filter would leak data, which is why integration tests try to reach another user's records. `userIsolation.integration.test.js` checks the main resources in one place; extend it with each new route that takes an ID. The Prometheus endpoint (`/metrics`) is deliberately platform-wide; its token is an operator secret.

## Anomaly detection

Baselines use the median and median absolute deviation, so a few spikes do not widen what counts as normal. A reading is compared with the same hour of the week when there is enough history, then the same hour of the day, then the overall baseline. It is statistics, not machine learning, so every flag can be explained. Details: [anomaly-detection.md](anomaly-detection.md).

## Uptime scheduling

Due monitors are claimed with `FOR UPDATE SKIP LOCKED` and a claim token with an expiry, so a slow check is not started twice and a crashed one is picked up again. Checks refuse private and loopback addresses by default, to stop users probing the server's own network.

## Questions to prepare for

- Why PostgreSQL and not a time-series database? One service to run and back up; rollups and retention cover the expected size. A time-series store would be the next step for many hosts.
- What breaks with two backend instances? In-memory state (above), and scheduled jobs that are not claimed row by row would need checking.
- How would you scale ingestion? Batch inserts, partition raw tables by time, then move jobs into a separate worker.
