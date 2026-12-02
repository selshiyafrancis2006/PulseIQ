# Anomaly detection

PulseIQ flags host metrics (CPU, memory, disk, swap, load average, network in
and out) that are far from what is normal for that host at that time. It also
flags API routes with unusual p95 latency, 5xx error rate or a drop in
throughput (see [Route anomalies](#route-anomalies-apm)). Both kinds are stored
in the same `anomalies` table, shown on the Anomalies page, and can be
acknowledged, muted and sent as notifications in the same way.

## How it works

1. **Baselines** (`recomputeBaselines`, every 30 minutes). For every host and
   metric the job stores a mean and a standard deviation built from hourly
   rollups. Three kinds of baseline are kept in `metric_baselines`:

   | `season_type`  | `season_key` | Built from                              | Needs per slot |
   |----------------|--------------|-----------------------------------------|----------------|
   | `overall`      | 0            | last 7 days                             | 12 hours       |
   | `hour_of_day`  | 0-23         | last 7 days, grouped by UTC hour        | 5 samples      |
   | `hour_of_week` | 0-167        | last 28 days, grouped by UTC weekday+hour | 3 samples    |

   Detection uses the most specific baseline that exists for the bucket:
   hour of week, then hour of day, then overall. Business-hour peaks are
   therefore compared with other business hours, not with the 7-day average.
   Hour slots use UTC so they do not move with daylight saving time.

   The stored `mean` is the **median** of the samples and `stddev` is
   `1.4826 x MAD` (median absolute deviation), so a few spikes in the history
   do not widen the baseline. If the MAD is 0 the standard deviation of the
   samples between the 5th and 95th percentile is used instead, and the result
   is never below 0.01. The most recent completed hour is left out of every
   baseline, and so is every hour that overlaps a past incident (including
   fast-pass incidents), so an incident does not teach the baseline that it is
   normal. The one exception is an incident you marked `not_anomaly`: its hours
   are used, because you told PulseIQ they are normal (see
   [Status and feedback](#status-and-feedback)).

   A baseline slot that no longer has enough samples is deleted. Detection also
   ignores a baseline whose `updated_at` is older than
   `ANOMALY_BASELINE_MAX_AGE_MINUTES` (default 180), so a stopped baseline job
   cannot leave detection running on old numbers.

2. **Hourly pass** (`detectHourlyAnomalies`, authoritative). Examines each
   completed hourly bucket once.

3. **Fast pass** (`detectFastAnomalies`, every 5 minutes after the 5-minute
   rollup). Looks at the last N completed 5-minute buckets (default 3) and
   only reports when all N deviate in the same direction. It asks for a larger
   z-score (default 4) because baselines come from hourly averages, which are
   smoother than 5-minute averages. When the hourly pass later reaches the
   same period it confirms the incident (`source` changes from `fast` to
   `hourly`) and its numbers replace the fast ones. The hourly pass never
   deletes a fast incident.

Both passes run in their own transaction. The fast pass never runs inside a
rollup transaction.

## Is a reading an anomaly?

A reading is reported when all of these hold (see `evaluateDeviation`):

- `|z| > threshold`, where `z = (value - mean) / max(stddev, floor)`.
  The floor is `minAbsDelta / threshold`, so a perfectly flat baseline still
  detects a real jump, and a tiny change on a very quiet metric is not
  magnified into a huge z-score.
- The direction is allowed for the metric (`spike`, `drop` or `both`).
- `|value - mean| >= minAbsDelta` (in the metric's unit).
- `value / mean >= minRatio` for spikes, `mean / value >= minRatio` for drops.

Default rules:

| Metric                     | Direction | Min delta | Min ratio |
|----------------------------|-----------|-----------|-----------|
| `cpu_usage`                | spike     | 10        | 1.25      |
| `memory_usage`             | spike     | 5         | 1.10      |
| `disk_usage`               | spike     | 3         | 1.05      |
| `swap_usage`               | spike     | 5         | 1.25      |
| `load_avg`                 | spike     | 0.5       | 1.5       |
| `network_in`, `network_out`| both      | 100       | 1.5       |

A metric without a rule uses direction `both` and no guards.

## Severity

Stored in `anomalies.severity`: `critical` when `|z| >= ANOMALY_CRITICAL_Z_THRESHOLD`
(default 5), otherwise `warning`. An incident keeps the highest severity it
reached.

## Warm-up

A metric on a host is **warming up** until its overall baseline rests on at
least `ANOMALY_WARMUP_SAMPLES` hourly samples (default 24). Nothing is reported
while warming up, and the hours seen during warm-up are examined once it ends
(within the 7-day scan window).

States returned by `GET /api/anomalies/status?host_id=<id>` per metric:

- `collecting`: no baseline yet (fewer than 12 hourly samples).
- `warming_up`: a baseline exists but has fewer than the warm-up samples.
- `active`: anomalies are reported. `seasonality` is `overall`, `hour_of_day`
  or `hour_of_week`, whichever baseline is in use.

## Incidents (flapping protection)

One row in `anomalies` is one incident. An anomalous bucket extends an open
incident when the incident ended at most `ANOMALY_INCIDENT_GAP_HOURS` (default
3) before that bucket started. This groups consecutive anomalous hours, and
short recoveries in between, into one row. Otherwise a new incident starts.

The row stores the worst reading (`value`, `baseline_mean`, `baseline_stddev`,
`deviation_score`), `bucket_start` (first bucket) and `ended_at` (end of the
last anomalous bucket).

## Route anomalies (APM)

Route anomalies are tracked per host, service and route, with three metrics:

| `metric_name`         | Measures (last 5 minutes) | Needs                       | Reported when |
|-----------------------|---------------------------|-----------------------------|---------------|
| `apm_p95_ms`          | p95 latency in ms         | 20 requests with a duration | z above threshold and value above normal x ratio |
| `apm_error_rate`      | 5xx responses in %        | 20 requests with a status   | z above threshold |
| `apm_throughput_drop` | number of requests        | 1 request (none: see below) | z below normal and normal above value x ratio |

- **Baseline** (`recomputeApmBaselines`, every 30 minutes and at startup).
  Built from hourly data in `apm_rollups` over the last 7 days and stored in
  `apm_route_metric_baselines`: the median, and `1.4826 x MAD` as the spread
  (falling back to the 5th-95th percentile standard deviation, never below
  0.01). p95 comes from the latency histogram, so it is a bucket boundary.
  Error rate hours need at least 20 requests with a status, p95 hours at least
  20 requests with a duration. Throughput is the hour's request count / 12.
  Past incidents are not left out of these baselines.
- **Slots.** An `overall` slot needs 12 hours. An `hour_of_day` slot (UTC) is
  stored from 3 samples, but the detector uses a slot only from 12 samples and
  otherwise falls back to `overall`. A 7-day window gives at most 7 samples per
  hour of day, so in practice route detection uses `overall`.
- **Detection** (`detectApmAnomalies`, every minute). Uses the traces of the
  last 5 minutes. `APM_ANOMALY_Z_THRESHOLD` (default 3) sets the z threshold and
  `APM_ANOMALY_MIN_RATIO` (default 1.5) the ratio for latency and throughput.
  A route with no requests in the window is handled by the next rule.
- **Complete outage.** An `apm_throughput_drop` incident with value 0 and
  severity `critical` is opened when a route has no requests in the window, has
  an `overall` throughput baseline, and in the 30 minutes before the window
  averaged at least 10 requests per 5 minutes, with traffic in at least 4 of the
  6 five-minute windows. Its normal value is that recent average. An already
  open throughput incident of a silent route drops to 0 as well. Quieter routes
  are not checked for outages. If traces stop arriving from a whole host, every
  qualifying route opens its own incident.
- **Severity** is `critical` from `APM_ANOMALY_CRITICAL_Z` (default 5, never
  below the z threshold), otherwise `warning`.
- **Incidents.** There is one open row per route and metric, with `ended_at`
  empty. While the metric stays anomalous the row is updated with the latest
  reading and severity. The first normal reading sets `ended_at`. If there is
  some traffic but not enough to judge, the incident stays open. With no
  requests at all, a latency or error rate incident is closed after 60 minutes
  and a throughput incident after 24 hours; closing then does not mean the
  route recovered. There is no cooldown and no warm-up state beyond the sample
  minimums above.

Route anomalies are separate from APM alert rules, which fire on fixed
thresholds that you configure.

## Status and feedback

Every anomaly has a status, changed with
`PATCH /api/anomalies/:id/status` and body `{ "status": "..." }`:

| Status         | Meaning                                   |
|----------------|-------------------------------------------|
| `open`         | New. The default.                         |
| `acknowledged` | Someone has seen it.                      |
| `expected`     | It was a known event (a deploy, a backup).|
| `not_anomaly`  | Feedback that it should not have fired.   |

The change is stored with the time and the user (`status_updated_at`,
`status_updated_by`). A status other than `open` stops the notification from
being sent if it has not gone out yet.

### What `expected` and `not_anomaly` change

Both statuses tell PulseIQ that a reading like this should not alert you. They
feed back into detection:

- **Tolerance.** For each series (host and metric, plus service and route for
  APM) the largest deviation from normal, `|value - baseline mean|`, that was
  marked `expected` or `not_anomaly` in the last `ANOMALY_FEEDBACK_LOOKBACK_DAYS`
  days is kept separately for spikes and for drops. It is widened by
  `ANOMALY_FEEDBACK_TOLERANCE_FACTOR` (default 1.25), so a slightly noisier
  repeat does not alert again.
- **Held back.** A reading that would be an anomaly but deviates no more than
  the tolerance in the same direction is not reported. This applies to the
  hourly and the fast pass, to route p95, error rate and throughput, and to
  complete outages (an outage is a drop of the route's whole recent traffic).
  For host metrics the reading is counted as `guarded` in the detection
  summary and neither opens nor extends an incident. For a route the reading
  counts as normal, so an open incident of that route ends.
- **Beyond the tolerance.** A reading that deviates more is reported as usual.
  If it extends an incident that carries feedback (a later hour of a host
  incident, a route incident that gets worse, or a partial throughput drop that
  becomes a full outage), that incident is **reopened**: its status goes back to
  `open` (`status_updated_by` is cleared) and it is sent again, subject to the
  24-hour rule under [Notifications](#notifications).
- **Baselines.** Hours of a `not_anomaly` incident are used when host baselines
  are built (see [How it works](#how-it-works)), so the baseline learns them.
  `expected` incidents are still left out, because they were real deviations.
  Route baselines never left incidents out.
- **Scope.** Feedback only applies to its own series and direction.
  `acknowledged` has no effect on detection. Setting the status back to `open`
  removes the feedback. It also ends when its anomaly row is deleted
  (`ANOMALY_RETENTION_DAYS`), so a lookback longer than the retention has no
  extra effect.

## Muting

`POST /api/anomalies/mute` silences notifications for one series:

```json
{ "host_id": 7, "metric_name": "cpu_usage", "duration_minutes": 120 }
```

- `service_name` and `route` are optional and make the mute specific to one
  APM route. Leave them out for a host metric.
- `duration_minutes` is a whole number from 1 to 10080 (7 days).
- Muting the same series again replaces the previous end time.
- `GET /api/anomalies/mutes?host_id=` lists the mutes still in force and
  `DELETE /api/anomalies/mutes/:id` cancels one. Both are also on the
  Anomalies page.
- A mute only affects notifications. Anomalies are still detected and shown.
- An open anomaly that is waiting to be sent while its series is muted is
  marked as handled and is **not** sent after the mute ends or is cancelled.

## Notifications

`dispatchAnomalyNotifications` runs after the fast pass, after the hourly
detection pass, and every minute with the APM job. It sends each new incident
once, through the same Slack, webhook and email channels as monitor alerts.
Extending an incident or raising its severity does not send it again.

Some rows are marked as handled without being sent:

- a route (APM) incident that recovered before it was sent;
- an `open` anomaly whose series is muted.

An incident reopened by feedback (see [Status and feedback](#status-and-feedback))
is sent again. Extending an incident does not send it again in any other case.

A host metric row always has `ended_at` (end of its last anomalous bucket), so
that does not stop it being sent. Anomalies whose status is not `open` are not
picked up. Each remaining anomaly is then checked in this order:

1. Detected more than 24 hours ago (by `bucket_start`, or `timestamp` for route
   anomalies): dropped.
2. Severity below `ANOMALY_NOTIFY_MIN_SEVERITY` (default `warning`, so
   everything is sent; `critical` sends critical only): dropped.
3. The user is inside a maintenance window: dropped.
4. Otherwise it is sent. If every channel fails, it is retried on a later run.

## API

All endpoints need a login. `host_id` must be a positive integer for a host
the user owns (400 if it is not valid, 404 if it is not theirs).

| Endpoint                             | Purpose                                       |
|--------------------------------------|-----------------------------------------------|
| `GET /api/anomalies?host_id=`        | Anomalies of a host, newest first.            |
| `GET /api/anomalies/status?host_id=` | Detection state per host metric (see Warm-up).|
| `PATCH /api/anomalies/:id/status`    | Set the status (see Status and feedback).     |
| `POST /api/anomalies/mute`           | Mute a series (see Muting).                   |
| `GET /api/anomalies/mutes?host_id=`  | Active mutes of a host, soonest to end first. |
| `DELETE /api/anomalies/mutes/:id`    | Cancel one of your mutes.                     |

Optional query parameters of `GET /api/anomalies` (an invalid value gives 400):

| Parameter     | Values                                                  |
|---------------|---------------------------------------------------------|
| `metric_name` | A host or APM metric name                               |
| `severity`    | `warning` or `critical`                                 |
| `status`      | `open`, `acknowledged`, `expected` or `not_anomaly`     |
| `source`      | Up to 32 characters (`fast` or `hourly` are stored)     |
| `from`, `to`  | Dates, inclusive, compared with `timestamp` (when the row was recorded) |
| `limit`       | 1-200, default 50                                       |
| `offset`      | 0 or more, default 0                                    |

Each anomaly includes the metric label and unit, `direction` (`spike` or
`drop`), `severity`, `source`, `bucket_start`, `ended_at`, `service_name`,
`route` and `status`.

## Settings

All are optional environment variables, listed with their defaults in
`backend/.env.example`. Validation is setting-specific: invalid numeric values
generally fall back to defaults, while APM settings treat zero as unset. Restart the backend after changing
one.

**Host metric detection**

| Variable                              | Default | Meaning                                  |
|---------------------------------------|---------|------------------------------------------|
| `ANOMALY_Z_THRESHOLD`                 | 3       | Warning threshold (above 0)              |
| `ANOMALY_CRITICAL_Z_THRESHOLD`        | 5       | Critical threshold (never below the warning threshold) |
| `ANOMALY_WARMUP_SAMPLES`              | 24      | Hourly samples before reporting (min 12) |
| `ANOMALY_INCIDENT_GAP_HOURS`          | 3       | Max quiet hours inside one incident (0 or more) |
| `ANOMALY_BASELINE_MAX_AGE_MINUTES`    | 180     | Detection ignores an older baseline (min 1) |
| `ANOMALY_DAILY_LOOKBACK_DAYS`         | 7       | Hour-of-day baseline window (min 2)      |
| `ANOMALY_DAILY_MIN_SAMPLES`           | 5       | Samples per hour-of-day slot (min 3)     |
| `ANOMALY_WEEKLY_LOOKBACK_DAYS`        | 28      | Hour-of-week baseline window (min 14)    |
| `ANOMALY_WEEKLY_MIN_SAMPLES`          | 3       | Samples per hour-of-week slot (min 2)    |
| `ANOMALY_FAST_PATH_ENABLED`           | true    | `false` turns the fast pass off          |
| `ANOMALY_FAST_CONSECUTIVE_BUCKETS`    | 3       | 5-minute buckets that must all deviate (min 2) |
| `ANOMALY_FAST_Z_THRESHOLD`            | 4       | Fast pass z threshold (never below `ANOMALY_Z_THRESHOLD`) |
| `ANOMALY_FAST_MIN_SAMPLES`            | 3       | Raw samples a 5-minute bucket needs (min 1) |
| `ANOMALY_FEEDBACK_LOOKBACK_DAYS`      | 14      | Days an `expected` / `not_anomaly` status holds back similar readings (min 1). Also used for route anomalies |
| `ANOMALY_FEEDBACK_TOLERANCE_FACTOR`   | 1.25    | Held-back deviation = marked deviation x this (min 1). Also used for route anomalies |
| `ANOMALY_<METRIC>_DIRECTION`          | per rule| `spike`, `drop` or `both`                |
| `ANOMALY_<METRIC>_MIN_DELTA`          | per rule| Minimum absolute change                  |
| `ANOMALY_<METRIC>_MIN_RATIO`          | per rule| Minimum ratio (min 1)                    |
| `ANOMALY_<METRIC>_Z_THRESHOLD`        | global  | Per-metric z threshold                   |

`<METRIC>` is the metric name in upper case, for example `ANOMALY_CPU_USAGE_MIN_DELTA`.

**Route anomalies (APM)**

| Variable                       | Default | Meaning                                     |
|--------------------------------|---------|---------------------------------------------|
| `APM_ANOMALY_Z_THRESHOLD`      | 3       | z-score a route must exceed                 |
| `APM_ANOMALY_MIN_RATIO`        | 1.5     | Ratio for latency and throughput            |
| `APM_ANOMALY_CRITICAL_Z`       | 5       | Critical threshold                          |
| `APM_ANOMALY_COOLDOWN_MINUTES` | 30      | No effect any more (still read, not used)   |

A value of 0 is treated as not set for these four.

**Notifications and retention**

| Variable                         | Default   | Meaning                                    |
|----------------------------------|-----------|--------------------------------------------|
| `ANOMALY_NOTIFY_MIN_SEVERITY`    | `warning` | Lowest severity that is sent (`warning` or `critical`) |
| `ANOMALY_RETENTION_DAYS`         | 30        | Anomalies older than this are deleted daily (min 1) |
| `ANOMALY_BUCKET_RETENTION_DAYS`  | 8         | How long examined hourly buckets are remembered (min 8) |

**Removed settings.** `ANOMALY_COOLDOWN_MINUTES` no longer exists; grouping
consecutive anomalies into incidents (`ANOMALY_INCIDENT_GAP_HOURS`) replaced
it. `BASELINE_MAX_AGE_MINUTES` was an older, wrong name for
`ANOMALY_BASELINE_MAX_AGE_MINUTES`. Neither does anything if it is still in an
`.env` file.
