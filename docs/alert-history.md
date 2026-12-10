# Alert History

The Alert History page (`/alert-history`) lists every alert raised for your
hosts: host metric thresholds, no-data, APM, process and host offline alerts.
You can filter, acknowledge, inspect and export them, and link to a single
alert. This page is the reference for the API and the behaviour behind it.
How rules decide when to raise an alert is in
[alert-thresholds.md](alert-thresholds.md).

Every request is scoped to the signed-in user's hosts. An alert that belongs to
someone else is reported as not found (`404`), never as forbidden.

## Endpoints

| Request | Purpose |
|---------|---------|
| `GET /api/alerts/history` | One page of alerts, with `total` and summary `counts` |
| `GET /api/alerts/history/filters` | Hosts, metrics and rules to fill the filter menus |
| `GET /api/alerts/history/version` | A token that changes when any of your alerts gets a new timeline event |
| `GET /api/alerts/history/export` | The filtered alerts as CSV |
| `GET /api/alerts/:id/details` | One alert, the rule as it was, a metric chart, and notification delivery |
| `GET /api/alerts/:id/events` | The timeline of one alert |
| `POST /api/alerts/:id/acknowledge` | Acknowledge one open alert |
| `POST /api/alerts/acknowledge/bulk` | Acknowledge up to 20 open alerts |
| `POST /api/alerts/acknowledge/undo` | Remove your own acknowledgements |

All of them need a JWT.

## Filters and sorting

`GET /api/alerts/history` and the export take the same query parameters.

| Parameter | Values |
|-----------|--------|
| `host_id` | A host id from `/api/alerts/history/filters` |
| `metric` | A metric name from `/api/alerts/history/filters` |
| `rule` | `alert:<id>` or `process:<id>` |
| `severity` | `critical`, `warning`, `info` |
| `status` | `active`, `resolved` |
| `kind` | `threshold`, `no_data`, `apm`, `process`, `host_offline` |
| `acknowledgement` | `acknowledged`, `unacknowledged` |
| `search` | Text of at most 100 characters. Case-insensitive partial match against host name, metric, service, route, process name or acknowledgement note. Spaces in metric searches also match underscores (for example, `cpu usage` matches `cpu_usage`). Narrows the list, total and export, but not summary counts. |
| `range` | `all` (default), `1h`, `24h`, `7d`, `custom` |
| `from`, `to` | Required with `range=custom`: ISO timestamps with a time zone |
| `sort` | `newest` (default), `oldest`, `severity`, `longest_open` |
| `limit` | 1 to 100, default 20 (history only) |
| `cursor` | The previous response's `next_cursor` (history only) |

The page sends search after typing pauses for 300 ms and keeps it in the URL as `?search=`.

The accepted values of the enumerated filters live in
`shared/alertHistoryFilters.json`; the API and the page both read that file, so
they cannot drift apart. An invalid value returns `400`.

Pages use a cursor, not an offset, so alerts raised while you browse do not
shift a page. A cursor only works with the sort it was issued for. The summary
`counts` follow the host and metric filters but ignore the status and severity
filters and text search, so the cards still summarise the whole selection.

`host_recovered` rows are never listed. A host coming back shows on the
`host_offline` alert as its `resolved_at` and a `resolve` event.

## Acknowledging

Only an **open** alert can be acknowledged.

| Request | Body | Behaviour |
|---------|------|-----------|
| `POST /api/alerts/:id/acknowledge` | `{ "note": "..." }` (optional) | `200` with the acknowledgement. `409` if the alert is already resolved. `404` if it is not yours. An alert that is already acknowledged keeps its first acknowledgement and note. |
| `POST /api/alerts/acknowledge/bulk` | `{ "ids": [1, 2], "note": "..." }` | 1 to 20 unique ids. Resolved and already acknowledged alerts are skipped and counted in `skippedCount`. |
| `POST /api/alerts/acknowledge/undo` | `{ "ids": [1] }` | Removes your own acknowledgements, so reminders resume. |

A note is optional, trimmed, and at most 500 characters. An acknowledged alert
sends no more reminders. If a warning escalates to critical, the
acknowledgement and its note are cleared so the critical level is seen again;
this is recorded as an escalation, not as an undo.

## Timeline

`GET /api/alerts/:id/events` lists what happened to an alert, oldest first:
`trigger`, `escalate`, `acknowledge`, `unacknowledge` and `resolve`. Database
triggers write these rows, so every alert kind is covered. Alerts that existed
before the timeline was added have backfilled events without a severity and
without an escalation.

## Alert details and links

`GET /api/alerts/:id/details` returns:

- `alert`: the alert in the same shape as a history row.
- `rule` and `rule_source`: the rule as it was when the alert opened.
  `rule_source` is `snapshot`, or `current` for older alerts that predate
  snapshots (the settings may have changed since).
- `chart`: the metric from 30 minutes before to 30 minutes after the trigger,
  or `null` for kinds with no metric chart.
- `deliveries` and `delivery_tracked`: the notification records. Host offline
  and process notifications are not tracked.

The page opens this view as a drawer. The open alert is kept in the URL as
`?alert=<id>`, for example `/alert-history?alert=123`, so it can be linked to
from a message. The alert does not have to be on the current page or match
the current filters: the page fetches it by id. If the id does not exist or is
not yours, the page says so and removes the parameter. Opening or closing the
drawer never resets the list or its filters.

## Keeping the page current

The page asks `GET /api/alerts/history/version` every 10 seconds and reloads the
list only when the token changed. It also reloads once a minute, to pick up what
has no timeline event (retention, a renamed host). Nothing is requested while the
browser tab is hidden.

New alerts that arrive while you are on the first page do not move the cards.
They are held behind a "N new alerts. Show" button. Changing a filter, pressing
**Refresh** or pressing that button shows them.

## CSV export

`GET /api/alerts/history/export` returns `alert-history.csv` for the current
filters and sort. The columns are `id`, `triggered_at`, `resolved_at`, `status`,
`severity`, `kind`, `host`, `metric`, `value`, `threshold`, `rule_id`,
`service`, `route`, `process`, `pid`, `acknowledged_at`, `acknowledged_by` and
`note`.

- At most 5,000 rows. When more alerts matched, the response header
  `X-Export-Truncated` is `true` and the page tells the user to narrow the
  filters. The server lists this header in CORS `exposedHeaders`; without that,
  a browser on another origin cannot read it.
- Limited to 10 exports per minute per user.
- Text that starts with `=`, `+`, `-`, `@`, a tab or a carriage return is
  prefixed with `'` so a spreadsheet does not run it as a formula. Numbers are
  left alone.

## Retention

Resolved alerts, and their timelines, are deleted after `ALERT_RETENTION_DAYS`
(default 90; `0` keeps them forever). Open alerts are never deleted, whatever
their age. Notification records that are `sent`, `failed` or `suppressed` are
deleted after `ALERT_OUTBOX_RETENTION_DAYS` (default 14); `pending` ones never
are. The cleanup runs daily with the other retention jobs. Deleting a host
deletes its alert history with it.

## Schema

`alerts`, `alert_events` (written by triggers), and `alert_notification_outbox`
are created by `backend/init.sql`. Existing databases apply, in order:

1. `backend/migrations/20261217_alert_history_tier2.sql`
2. `backend/migrations/20261218_alert_history_tier3.sql`

Both are safe to run more than once.

## Tests

| What | Where |
|------|-------|
| History, filters, paging, retention | `backend/tests/alertHistory.integration.test.js` |
| Shared filters, alert kinds, escalation and outage retention | `backend/tests/alertHistory.tier4.integration.test.js` |
| Notes, undo, details, export, acknowledging resolved alerts | `backend/tests/alertHistory.tier3.integration.test.js` |
| Export header exposed to other origins | `backend/tests/alertHistory.cors.integration.test.js` |
| Page behaviour and the `?alert=` link | `frontend/src/pages/AlertHistory*.test.jsx` |
| Detail drawer | `frontend/src/components/alerts/AlertDetailDrawer.test.jsx` |
| Browser flow and accessibility | `frontend/e2e/alert-history*.spec.js` |

Backend integration tests share one database, so run them with
`npx jest --runInBand`. Outside Docker, point them at the compose database with
`TEST_DB_HOST=localhost` and `TEST_DB_PORT=5433`.
