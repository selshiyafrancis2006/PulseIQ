# Logs

## Where logs come from

- PulseIQ's own API requests (secrets redacted, routine polling skipped).
- The agent tailing files (`LOG_FILES=api=/var/log/myapp/api.log`), one event per
  line. It survives rotation and restarts and retries while the backend is down.
  With Docker Compose, put `LOG_DIR` (the folder on your machine) and `LOG_FILES`
  (paths under `/var/log/app`) in the `.env` next to `docker-compose.yml`, then
  run `docker compose up -d --build agent`.
- A failed login with an existing email appears in that account's logs.
- The Node logger in `agent/pulseiq-logger.js` (copy it with `log-redaction.js`).
- `POST /api/agent/logs` with a host key in `x-api-key`: up to 500 events and
  1 MB per request, 60 requests a minute per host.

```json
{ "logs": [{ "message": "payment failed", "level": "ERROR",
  "attributes": { "order_id": 42 }, "trace_id": "32 hex characters" }] }
```

## Searching

Words are matched as one phrase against message, service, source and endpoint.
Field filters are combined with AND: `status_code:5xx`, `duration:>500`,
`method:POST`, `level:error`, `service:api`, `host:web`, `trace_id:…`, `ip:…`,
`@order_id:42`. Filters are kept in the URL. Drag on the chart to zoom.

## Live tail

The page opens `ws(s)://…/?channel=logs&token=…`. The server sends a notice (at
most one a second per user) and the page loads the rows through the API, so the
same filters apply. Without the socket the page polls every 5 seconds. Notices
are kept in memory: with several backend processes, a page connected to another
process only sees new logs through the 30 second fallback poll.

## Patterns

Groups messages after replacing numbers, ids and quoted strings. It shows errors
unless a level is chosen, and reads at most the newest 20,000 matching rows.

## Alerts

"More than N matching logs in M minutes" (M up to 60, 20 rules per user), checked
every minute. You are told once when it starts and once when it recovers, on
your active notification channels. A maintenance window for everything (or for
the filtered host) holds the message back until the window ends. Events are
counted by their own timestamp, so logs delivered later than the window are not
counted.

## Related data

A log with a trace id links to its trace and to the other logs of that trace.
A log from a host links to the host page and to the host's logs five minutes
either side. The host and trace pages link back.

## Keyboard and export

`/` focuses search, `j` and `k` move through entries, `Esc` closes the details.
CSV and JSON export the newest 10,000 matching logs.

## Retention

`LOG_RETENTION_DAYS` (default 7, 0 keeps everything).

## Database

On an existing database run these, in order, then restart the backend:

```
backend/migrations/20261225_logs_pagination_index.sql
backend/migrations/20261226_logs_ingestion.sql
backend/migrations/20261227_logs_search_alerts.sql
```

The last one needs the `pg_trgm` extension (the database owner can create it) and
blocks log writes while it builds the indexes.

## Search benchmark

1,000,000 rows over 6 days, one user, PostgreSQL 16 on a 1-CPU, 4 GB Linux
container, median of 5 warm runs. "List" is the first page of 100.

| Search (7d range) | List, indexed | List, no index | Count, indexed | Count, no index |
| --- | --- | --- | --- | --- |
| rare word (100 matches) | 5.1 ms | 739.1 ms | 1.6 ms | 736.6 ms |
| uncommon word (1%) | 8.8 ms | 722.0 ms | 16.2 ms | 708.2 ms |
| common word (most rows) | 1.5 ms | 1208.3 ms | 683.1 ms | 679.9 ms |
| no match | 0.5 ms | 714.7 ms | 0.3 ms | 713.6 ms |
| attribute @order_id | 0.6 ms | 286.9 ms | 0.4 ms | 285.3 ms |

Counting a word that matches most rows is still a full scan. Terms shorter than
three characters cannot use the index, and the indexes slow down inserts
(not measured). To repeat it, create a `*_bench` database from `init.sql`, then:

```
DB_NAME=pulseiq_bench node scripts/benchmarkLogSearch.js
```
