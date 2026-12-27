# Process Monitor

The **Processes** page shows what is running on a host: CPU, memory and the
state the operating system reports for each process. The agent collects the
list with `systeminformation`; the backend keeps only the latest snapshot per
host (it is a picture of "right now", not a history).

## Endpoints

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

## Top-N behaviour

A host can have thousands of processes, so the agent does not send all of
them. It sends the 15 busiest by CPU and the 15 largest by memory (without
duplicates, so at most 30), and the backend stores at most 50 entries. The
totals are different: `total_count` and `state_counts` are counted by the agent
over **every** process on the host, so the "Total Processes" and "Running"
cards are the host's real numbers and not the size of the list. The table, its
search and the "Highest CPU / Memory" cards only cover the listed processes.

## Detail fields

Open a row on the Processes page to see the parent PID, user, start time,
thread count and command. A field the OS does not provide shows as `—`: the
user is not available on Windows, and thread counts are read only on Linux and
Windows.

Command lines (or paths) are **not sent unless** `PROCESS_COMMAND_ENABLED=true`
is set on the agent. When it is, the agent masks obvious secrets (password and
token flags, URL credentials, bearer headers, known token formats, long random
strings) and cuts the text to 300 characters. Masking is a best effort and
cannot catch every secret.

## Grouping by name

The agent adds up CPU and memory by process name over **every** process, then
sends the 15 busiest names by CPU and the 15 largest by memory, each with up to
5 of its processes. Group memory is the sum of resident sizes, so memory shared
between processes is counted once per process.

## CPU percentages

CPU is a share of the whole host: 100% means every core is busy. macOS and BSD
report per-core percentages, so the agent divides them by the core count.

## Live updates

The page opens the WebSocket with `channel=processes` and gets
`{"type":"processes","host_id":…,"collected_at":…}` when a new snapshot is
saved, then reloads it. While connected it also polls every 60 seconds (or the
agent interval if longer); otherwise it polls at the agent interval.

`/processes?host=ID` opens a given host. The host page links there from its
"Top processes" card. The status filter, sort and grouping are remembered in
the browser.

## Process status

Status is the state the operating system reports (`running`, `sleeping`,
`idle`, `blocked`, `stopped`, `zombie`; anything else is `other`). It is never
derived from CPU use. On Windows `systeminformation` usually cannot read a
per-process state, so most processes there show as `Unknown`; the page says so
instead of guessing.

## Stale lists and offline hosts

A list is marked stale once it is more than three reporting intervals old
(90 seconds for the default 30 second interval; the agent sends its interval
with every snapshot, and 30 seconds is assumed for older agents). If the host
itself is offline (the same status as on the Hosts page) the page says so.

## Agent setting

| Variable | Default | Description |
|---|---|---|
| `PROCESS_INTERVAL_MS` | `30000` | How often the agent sends the process list. `0` turns process reporting off. Values below `5000` are raised to `5000`; an empty or invalid value uses the default. |
| `PROCESS_COMMAND_ENABLED` | `false` | Also send each reported process's command line or path, with obvious secrets masked. |

## Upgrading an existing database

Run the migration once. It is safe to re-run, and snapshots from older agents
keep working:

```bash
psql -h localhost -U <db_user> -d pulseiq -f backend/migrations/20261206_host_process_totals.sql
psql -h localhost -U <db_user> -d pulseiq -f backend/migrations/20261207_host_process_depth.sql
```

Run the second migration **before** starting the new backend. Then restart the
agent so it sends the totals, states, interval, detail fields and groups.
