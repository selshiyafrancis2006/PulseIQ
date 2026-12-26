# Service Health

One page for your monitors, APM services and hosts.

## Statuses

| Status | Meaning |
| --- | --- |
| Healthy | The source's own rules pass |
| Degraded | APM latency or error rate is above the warning limit |
| Down | Monitor down, host offline, or APM above the critical limit |
| No data | Nothing recent to judge (paused, stale, never reported) |
| Maintenance | Inside a maintenance window |

## Time ranges and sorting

| Range | Timeline | Bucket |
| --- | --- | --- |
| 1h | 12 bars | 5 minutes |
| 24h (default) | 24 bars | 1 hour |
| 7d | 28 bars | 6 hours |

The range changes the timeline and uptime only. Current status, p95 and error
rate are unchanged (APM uses the last hour). APM history reaches back only as far
as `TRACE_RETENTION_DAYS` (default 7). Host history uses 5-minute rollups once
raw samples are pruned. "Worst first" orders by status, uptime, then name.

## My services

Group monitors, APM services and hosts. The group takes its worst member status.
Members in maintenance are ignored unless all of them are.

Each group also appears in the list, so it is counted in the summary and works
with search, filters and sorting. Its history takes the worst member status per
bucket, and its uptime is the lowest member uptime (not a combined figure).

Detail pages refresh every 30 seconds and have their own time range.

## Alerts

Checked every minute and sent to all active notification channels.

- A change must be seen twice in a row. From Healthy, any mix of Degraded and Down counts.
- No data and Maintenance never notify.
- No recovery is sent while a member that failed has no data (paused monitors excepted).
- Nothing is sent while an all-resources maintenance window is open.
- A problem alert is skipped if every member causing it already has its own open
  alert (monitor down, host offline, APM alert).
- A recovery is sent only if the problem alert was sent.

## API

- `GET /api/service-health?range=1h|24h|7d`
- `GET /api/service-health/:serviceId`
- `GET|POST /api/service-health/groups`
- `GET|PUT|DELETE /api/service-health/groups/:groupId`

## Upgrading an existing database

Run these before starting the backend (safe to run again):

```bash
psql -d pulseiq -f backend/migrations/20261221_service_groups.sql
psql -d pulseiq -f backend/migrations/20261222_service_group_alerts.sql
psql -d pulseiq -f backend/migrations/20261224_service_group_alert_causes.sql
```
