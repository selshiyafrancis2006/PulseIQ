# Alert Thresholds

Alert Thresholds (sidebar: **Alert Thresholds**) is where you decide when a
metric raises an alert. A rule watches one metric, on one host or on all of
your hosts, and opens an alert when the value crosses a level for long enough.
Alerts appear on the **Alert History** page and are sent to your notification
channels.

Rules for host metrics (`cpu_usage`, `memory_usage`, `disk_usage`,
`network_in`, `network_out`, `load_avg`, `swap_usage`) are described here. APM
rules (`apm_p95_ms`, `apm_error_rate`, `apm_throughput_drop`) use the same
page, limit, duplicate check and notification pipeline, with their own window
settings; see [APM.md](APM.md).

## A rule

| Field                  | Meaning                                                                 |
|------------------------|-------------------------------------------------------------------------|
| `metric_name`          | The metric to watch.                                                    |
| `host_id`              | One host, or empty for every host you own.                             |
| `operator`             | `>`, `>=`, `<` or `<=`.                                                 |
| `threshold`            | The **warning** level. Non-negative; at most 100 on percentage metrics. |
| `critical_threshold`   | Optional **critical** level, further out than `threshold`.             |
| `recovery_threshold`   | Optional level the value must come back to before the alert closes.    |
| `duration`             | Number of consecutive samples that must breach (1 to 3600).            |
| `duration_seconds`     | Optional. Breach for this long instead (1 to 86400); replaces `duration`. |
| `severity`             | `warning` or `critical`. Only used when there is no `critical_threshold`. |
| `notification_routing` | `ALL` active channels, or `SELECTED` (with `channel_ids`).             |
| `renotify_minutes`     | Optional reminder interval while the alert stays open (5 to 10080).    |
| `no_data_minutes`      | Optional no-data condition (1 to 1440).                                |
| `is_active`            | Disabled rules are kept but never evaluated.                           |

"Further out" means higher for `>` and `>=`, and lower for `<` and `<=`. The
API refuses a critical level that is not further out than the warning level,
and a recovery level that is not back inside it.

## Levels

With only `threshold`, the rule has one level and its `severity` decides the
label. Adding `critical_threshold` makes the rule two-level:

- a value past `threshold` opens a **warning** alert;
- a value past `critical_threshold` opens a **critical** alert, or **escalates**
  an open warning alert to critical (the same alert, not a second one);
- a rule with a `critical_threshold` must have `severity` `warning`.

## Duration

A single bad sample does not have to fire an alert.

- **Sample count** (`duration`): the value must breach on this many samples in a
  row. One good sample resets the count.
- **Time** (`duration_seconds`): the value must keep breaching for this many
  seconds, measured from the first breaching sample to the current one, using
  each sample's own collection time.

With a time-based duration, a silence longer than
`ALERT_DURATION_MAX_GAP_SECONDS` (default 300) between two breaching samples
restarts the timer. Missing samples never count as time spent breaching.

## Recovery

Without a `recovery_threshold` an alert closes on the first sample that is no
longer breaching. With one, the alert stays open while the value sits between
the two levels, so a value hovering around the threshold does not open and
close alerts over and over. Closing queues a recovery notification. If the
trigger itself was never sent (it was muted by a maintenance window), the
recovery is stored as `suppressed` too, so you never get a "recovered" for an
alert you were not told about.

Samples older than `METRIC_ALERT_MAX_SAMPLE_AGE_SECONDS` (default 300) when
they arrive, such as a replayed backlog, can neither open nor close an alert.

## No data

A rule with `no_data_minutes` also alerts when its metric stops arriving while
the host is still online, for example a collector that broke or a host that
only sends a heartbeat. Rules of this kind:

- are checked once a minute by a background job, because nothing arrives to
  trigger an evaluation;
- never open a no-data alert for a host that is offline (the host-offline alert
  covers that) or for a metric the host has never reported;
- close the alert, and send a recovery, when the metric is seen again.

## Duplicates and the rule limit

Two rules are identical when owner, scope, metric, operator, all three levels,
duration and no-data limit are the same. Creating or editing a rule into a
duplicate returns **409** with `existing_rule_id`. The enabled flag, severity
label and notification settings do not change when a rule fires, so they do not
make two rules different.

A user can have at most **100** rules, host and APM rules together. Creating
the 101st returns **409**. The count and the duplicate check run under one
per-user lock, so simultaneous requests cannot exceed the limit.

## Preview

`POST /api/alert-rules/preview` replays the last 1 to 72 hours (default 24) of
real samples through the rule you are editing, without saving it. It returns
the number of alerts the rule would have raised (`total_fires`, and how many of
them were critical), a per-host summary, and a downsampled chart for one host.
It uses the same decision logic as live evaluation (`alertRuleEngine.js`), so
the preview and the real behaviour cannot drift apart. Previews are limited to
60 per minute per user.

## Notifications

Alert state changes are saved together with a message in the
`alert_notification_outbox` table, in the same transaction, so an alert is never
saved without its notification or the other way round. A background worker then
delivers the messages every minute:

| Outbox status | Meaning                                                          |
|---------------|------------------------------------------------------------------|
| `pending`     | Waiting to be sent, or waiting to be retried.                    |
| `sent`        | Delivered to every channel it was addressed to.                  |
| `failed`      | Gave up after `ALERT_NOTIFY_MAX_ATTEMPTS` attempts.              |
| `suppressed`  | Deliberately not sent, with the reason in `last_error`.          |

- **Retries**: the wait before the second attempt is
  `ALERT_NOTIFY_RETRY_BASE_SECONDS` and doubles after every failure, up to 15
  minutes. Only the channels that failed are retried.
- **Order**: a message waits while an older one for the same alert is still
  pending, so "recovered" never overtakes the "triggered" it follows.
- **Routing**: `ALL` sends to every active channel you own; `SELECTED` only to
  the channels chosen on the rule.
- **Maintenance windows**: a window that is not tied to one monitor mutes
  metric notifications while it is open. The alert is still saved, so history
  stays complete; the message is stored as `suppressed`. The first notice is
  delayed, not dropped: if the alert is still going on after the window, it is
  sent then, even with reminders off (see [maintenance.md](maintenance.md#delayed-alerts)).
- **Reminders**: with `renotify_minutes`, an alert that is still open sends a
  reminder when that time has passed since the last message. A reminder that is
  not due, or that falls inside a maintenance window, is skipped rather than
  stored as suppressed. Acknowledging an alert stops its reminders. If it then
  escalates to critical, the acknowledgement is cleared and reminders resume.

## Alert History


This section is an overview. The full reference (filters, links, export, retention) is in [alert-history.md](alert-history.md).
`GET /api/alerts/history` returns one page of alerts, newest first (`limit` 1
to 100, default 20), filtered by `host_id`, `metric`, `status` (`active` or
`resolved`) and `severity` (`warning`, `critical` or `info`). It also returns
the matching `total` and `counts` for the summary cards. The counts follow the
host and metric filters but ignore the status and severity filters, so the
cards stay a summary of the whole selection. `total` equals `active` plus
`resolved`, and also `critical` plus `warning` plus `info`.

Pages use a cursor on `(timestamp, id)`, not an offset. Pass the response's
`next_cursor` as `cursor` to get the next page; it is `null` on the last one.
Alerts raised in the meantime do not shift the page. `offset` is refused.

`host_recovered` events are not listed or counted: the recovery shows on the
`host_offline` alert through its `resolved_at`. Acknowledged alerts carry
`acknowledged_by_email`, and escalated ones `escalated_at`.

### Timeline

`GET /api/alerts/:id/events` lists what happened to one alert, oldest first:
`trigger`, `escalate`, `acknowledge`, `unacknowledge` and `resolve`, each with
its time and the severity at that moment. Database triggers write the `alert_events` table, so
every kind of alert is covered. Alerts that existed before the table was added
have no severity on their backfilled events, and no escalation event.

### Refresh

The page polls `GET /api/alerts/history/version` every 10 seconds. The version
changes when any of your alerts gets a new timeline event, and only then does
the page reload the list and counts. It also reloads once a minute, to pick up
what has no event (retention, a renamed host). Nothing is requested while the
tab is hidden.

If a refresh finds new alerts on the first page, the cards stay where they are
(and are updated in place) and a "N new alerts. Show" button appears. Changing a
filter, pressing **Refresh** or pressing that button shows the new list. The
page also shows when it was last checked.

### Statuses

| Status     | Meaning                    | On the card          |
|------------|----------------------------|----------------------|
| `active`   | `resolved_at` is `null`    | Triggered, "Open for" |
| `resolved` | `resolved_at` has a time   | Resolved, "Duration" |

Acknowledgement is separate from status: an alert can be acknowledged while it
is still active.

### Alert kinds

The `kind` query parameter groups alerts as follows. The `kind` field of an
alert is only `threshold` or `no_data`; APM, process and host offline alerts
are told apart by `metric_name`.

| `kind`         | Matches                                   | Closes when                          |
|----------------|-------------------------------------------|--------------------------------------|
| `threshold`    | Host metric rules                         | The metric recovers                  |
| `no_data`      | A metric stopped while the host is online | The metric arrives again             |
| `apm`          | `metric_name` starting with `apm_`        | The service or route recovers        |
| `process`      | `metric_name` starting with `process_`    | The process recovers                 |
| `host_offline` | `metric_name` is `host_offline`           | The host reports again               |

### Recovery events

When a host comes back, a `host_recovered` row is stored and the open
`host_offline` alert gets its `resolved_at`. The history shows one alert for the
outage, with a `resolve` event in its timeline. Other kinds have no recovery
row: their alert is simply resolved.

### Acknowledge

| Request                             | Body                            | Notes                         |
|-------------------------------------|---------------------------------|-------------------------------|
| `POST /api/alerts/:id/acknowledge`  | `{ "note": "..." }` (optional)  | Open alerts only (`409` if resolved); keeps an earlier acknowledgement and its note |
| `POST /api/alerts/acknowledge/bulk` | `{ "ids": [1, 2], "note": "" }` | 1 to 20 ids; skips resolved and acknowledged alerts |
| `POST /api/alerts/acknowledge/undo` | `{ "ids": [1] }`                | Only your own acknowledgements |

An acknowledged alert sends no more reminders. If a warning escalates to
critical, the acknowledgement and note are cleared so that it is seen again.

### Filter values

The accepted values of `severity`, `status`, `kind`, `acknowledgement`, `range`
and `sort` are listed in `shared/alertHistoryFilters.json`. The API and the page
both read that file. `host_id`, `metric` and `rule` (`alert:<id>` or
`process:<id>`) come from `GET /api/alerts/history/filters`. `range=custom`
also needs `from` and `to`, ISO timestamps with a time zone.

### Example responses

`GET /api/alerts/history`

```json
{
  "alerts": [
    {
      "id": 1,
      "metric_name": "cpu_usage",
      "host_id": 1,
      "host_name": "web-1",
      "current_value": 95,
      "threshold_value": 90,
      "severity": "Critical",
      "kind": "threshold",
      "timestamp": "2026-12-10T10:19:51.154Z",
      "status": "active",
      "resolved_at": null,
      "escalated_at": null,
      "acknowledged_at": null,
      "acknowledged_by": null,
      "acknowledged_by_email": null,
      "ack_note": null,
      "rule_id": 1,
      "service_name": null,
      "route": null,
      "process_name": null,
      "process_pid": null,
      "process_started_at": null
    }
  ],
  "total": 1,
  "limit": 20,
  "next_cursor": null,
  "version": "d0bd571dc19c083d82f023c9666c5574",
  "counts": { "total": 1, "active": 1, "resolved": 0, "warning": 0, "critical": 1, "info": 0 }
}
```

`process_pid` is returned as a string.

`GET /api/alerts/:id/events`

```json
{
  "events": [
    { "type": "trigger", "severity": "Critical", "value": 95, "threshold": 90,
      "user_email": null, "note": null, "created_at": "2026-12-10T10:19:51.154Z" },
    { "type": "acknowledge", "severity": "Critical", "value": null, "threshold": null,
      "user_email": "you@example.com", "note": "Looking into it",
      "created_at": "2026-12-10T10:19:51.172Z" }
  ]
}
```

`POST /api/alerts/:id/acknowledge`

```json
{
  "message": "Alert acknowledged",
  "id": 1,
  "acknowledged_at": "2026-12-10T10:19:51.172Z",
  "acknowledged_by": 1,
  "acknowledged_by_email": "you@example.com",
  "ack_note": "Looking into it"
}
```

`POST /api/alerts/acknowledge/bulk`

```json
{
  "message": "Bulk acknowledgement completed",
  "requestedCount": 1,
  "acknowledgedCount": 0,
  "skippedCount": 1,
  "alerts": []
}
```

Errors are `{ "error": "..." }` with status 400 (bad input) or 404 (not your
alert).

### Tests

| What                                   | Where                                                      |
|----------------------------------------|------------------------------------------------------------|
| Filter values, every alert kind, retention | `backend/tests/alertHistory.tier4.integration.test.js` |
| Page behaviour                         | `frontend/src/pages/AlertHistory*.test.jsx`                |
| Filter contract                        | `frontend/src/components/alerts/AlertFilters.contract.test.jsx` |
| Browser flow                           | `frontend/e2e/alert-history.spec.js`                       |
| Accessibility (axe)                    | `frontend/e2e/alert-history-a11y.spec.js`                  |

The axe check is skipped unless `@axe-core/playwright` is installed
(`npm install -D @axe-core/playwright` in `frontend`).

### Storage

`alerts.severity` is stored lowercase and limited by a CHECK constraint. The
API returns `Warning`, `Critical` and `Info`.

Existing installations apply
`backend/migrations/20261217_alert_history_tier2.sql`.

### Query performance

`EXPLAIN ANALYZE` of the list query on PostgreSQL 16 with 100,000 alerts on 51
hosts (median of 5 warm runs; a local measurement, so compare the columns
rather than the absolute times). The first user owns 10 hosts and about 20,000
alerts; the quiet user owns one host with 5 old alerts.

| Request               | Before (offset) | After (keyset) | Index used after                |
|-----------------------|-----------------|----------------|---------------------------------|
| First page            | 0.19 ms         | 0.60 ms        | `idx_alerts_host_time_id`       |
| Page 200              | 8.98 ms         | 0.46 ms        | `idx_alerts_host_time_id`       |
| `status=active`       | 2.43 ms         | 1.29 ms        | `idx_alerts_open`               |
| `severity=critical`   | 1.44 ms         | 0.95 ms        | `idx_alerts_host_severity_time` |
| Quiet user, first page | 34.53 ms       | 0.18 ms        | `idx_alerts_host_time_id`       |

The first page of a busy user is slightly slower, because up to one page is
read from each host before merging. In return the cost does not grow with the
page number or with other users' history. `total` and the summary `counts`
still read every matching alert, which is why the page reloads them only when
something changed.

The host and metric menus come from `GET /api/alerts/history/filters`. The page
loads them once, and again only when the list shows a host or metric the menus
do not know yet, so refreshing the list never reloads them.

## Retention

Resolved alerts are deleted after `ALERT_RETENTION_DAYS` (default 90; `0` keeps
them forever). Open alerts are never deleted, whatever their age. Outbox rows
that are `sent`, `failed` or `suppressed` are deleted after
`ALERT_OUTBOX_RETENTION_DAYS` (default 14); a message that is still `pending`
is never deleted. The cleanup runs daily at 03:00 with the other retention
jobs.

## Settings

| Variable                            | Default | Effect                                                        |
|-------------------------------------|---------|---------------------------------------------------------------|
| `ALERT_RETENTION_DAYS`              | 90      | Days to keep resolved alerts. `0` keeps them forever.         |
| `ALERT_OUTBOX_RETENTION_DAYS`       | 14      | Days to keep sent, failed and suppressed notification records. |
| `ALERT_NOTIFY_MAX_ATTEMPTS`         | 6       | Delivery attempts per notification before it is marked `failed`. |
| `ALERT_NOTIFY_RETRY_BASE_SECONDS`   | 30      | Wait before the second attempt; doubles after every failure.  |
| `ALERT_DURATION_MAX_GAP_SECONDS`    | 300     | Silence that restarts a time-based duration.                  |
| `METRIC_ALERT_MAX_SAMPLE_AGE_SECONDS` | 300   | Samples older than this on arrival cannot open or close alerts. |

An invalid value (not a whole number, or below the minimum) falls back to the
default. All of them are listed in `backend/.env.example`.

## Code map

| Area                       | File                                                    |
|----------------------------|---------------------------------------------------------|
| Decision logic             | `backend/src/services/alertRuleEngine.js`               |
| Live evaluation, rule CRUD | `backend/src/services/alert.service.js`                 |
| History and acknowledge    | `backend/src/services/alertHistory.service.js`          |
| Preview                    | `backend/src/services/alertRulePreview.service.js`      |
| No data                    | `backend/src/services/alertNoData.service.js`           |
| Duplicates and the lock    | `backend/src/services/alertRuleDuplicates.service.js`   |
| Rule limit                 | `backend/src/services/alertRuleLimit.service.js`        |
| Outbox and delivery        | `backend/src/services/alertNotificationOutbox.service.js` |
| Retention                  | `backend/src/services/alertRetention.service.js`        |
## Applying the Tier 2 migration

Fresh installations receive the schema through backend/init.sql. Existing installations must apply the migration explicitly because PostgreSQL does not rerun initialization scripts for an existing data volume.

Before deploying the Tier 2 backend to an existing installation:

1. Take and verify a database backup.
2. From the repository root, apply the migration:

   `cmd /c "docker compose exec -T db psql -v ON_ERROR_STOP=1 -U postgres -d pulseiq < backend\migrations\20261217_alert_history_tier2.sql"`

3. Confirm the migration completed successfully before deploying the new backend code.

The migration is designed to be safe to run more than once. Keep the backup until deployment verification is complete. Adjust the database name or Compose service if the deployment uses different values.

## Alert History: notes, undo, details and export

- `POST /api/alerts/:id/acknowledge` and `/api/alerts/acknowledge/bulk` accept an optional `note` (up to 500 characters).
- `POST /api/alerts/acknowledge/undo` with `{ "ids": [1] }` removes your own acknowledgements, so reminders resume.
- `GET /api/alerts/:id/details` returns the rule as it was, a chart of 30 minutes either side of the trigger, and delivery status. Host offline and process notifications are not tracked.
- `GET /api/alerts/history/export` takes the same filters and sort as the history list and returns CSV, at most 5,000 rows (`X-Export-Truncated` says whether more matched). Limited to 10 exports per minute.
- Existing databases need `backend/migrations/20261218_alert_history_tier3.sql`.
