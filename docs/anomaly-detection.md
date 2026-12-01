# Anomaly detection

PulseIQ flags host metrics (CPU, memory, disk, swap, load average, network in
and out) that are far from what is normal for that host at that time. Route
latency anomalies from APM share the same table and are not covered here.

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

## Settings

All are optional environment variables (see `backend/.env.example`).

| Variable                              | Default | Meaning                                  |
|---------------------------------------|---------|------------------------------------------|
| `ANOMALY_Z_THRESHOLD`                 | 3       | Warning threshold                        |
| `ANOMALY_CRITICAL_Z_THRESHOLD`        | 5       | Critical threshold                       |
| `ANOMALY_WARMUP_SAMPLES`              | 24      | Hourly samples before reporting (min 12) |
| `ANOMALY_INCIDENT_GAP_HOURS`          | 3       | Max quiet hours inside one incident      |
| `ANOMALY_DAILY_LOOKBACK_DAYS` / `_MIN_SAMPLES`  | 7 / 5  | Hour-of-day baseline         |
| `ANOMALY_WEEKLY_LOOKBACK_DAYS` / `_MIN_SAMPLES` | 28 / 3 | Hour-of-week baseline        |
| `ANOMALY_FAST_PATH_ENABLED`           | true    | Turn the fast pass on or off             |
| `ANOMALY_FAST_CONSECUTIVE_BUCKETS`    | 3       | 5-minute buckets that must all deviate   |
| `ANOMALY_FAST_Z_THRESHOLD`            | 4       | Fast pass z threshold                    |
| `ANOMALY_FAST_MIN_SAMPLES`            | 3       | Raw samples a 5-minute bucket needs      |
| `ANOMALY_<METRIC>_DIRECTION`          | per rule| `spike`, `drop` or `both`                |
| `ANOMALY_<METRIC>_MIN_DELTA`          | per rule| Minimum absolute change                  |
| `ANOMALY_<METRIC>_MIN_RATIO`          | per rule| Minimum ratio                            |
| `ANOMALY_<METRIC>_Z_THRESHOLD`        | global  | Per-metric z threshold                   |
| `APM_ANOMALY_CRITICAL_Z`              | 5       | Critical threshold for route latency     |

`<METRIC>` is the metric name in upper case, for example `ANOMALY_CPU_USAGE_MIN_DELTA`.

Invalid values fall back to the default instead of breaking detection.
