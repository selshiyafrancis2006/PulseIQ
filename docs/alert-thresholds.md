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
  stays complete; the message is stored as `suppressed`.
- **Reminders**: with `renotify_minutes`, an alert that is still open sends a
  reminder when that time has passed since the last message. A reminder that is
  not due, or that falls inside a maintenance window, is skipped rather than
  stored as suppressed. Acknowledging an alert stops its reminders. If it then
  escalates to critical, the acknowledgement is cleared and reminders resume.

## Alert History

`GET /api/alerts/history` returns one page of alerts (`limit` 1 to 100,
default 20, plus `offset`), filtered by `host_id`, `metric`, `status`
(`active` or `resolved`) and `severity`. It also returns the matching `total`
and `counts` for the summary cards. The counts follow the host and metric
filters but ignore the status and severity filters, so the cards stay a
summary of the whole selection. `total` equals `active` plus `resolved`, and
also `critical` plus `warning`.

`host_recovered` events are not listed or counted: the recovery shows on the
`host_offline` alert through its `resolved_at`. Acknowledged alerts carry
`acknowledged_by_email`.

The host and metric menus come from `GET /api/alerts/history/filters`. The page
loads them once, and again only when the list shows a host or metric the menus
do not know yet, so the 10-second refresh runs only the list queries.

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
| Preview                    | `backend/src/services/alertRulePreview.service.js`      |
| No data                    | `backend/src/services/alertNoData.service.js`           |
| Duplicates and the lock    | `backend/src/services/alertRuleDuplicates.service.js`   |
| Rule limit                 | `backend/src/services/alertRuleLimit.service.js`        |
| Outbox and delivery        | `backend/src/services/alertNotificationOutbox.service.js` |
| Retention                  | `backend/src/services/alertRetention.service.js`        |
