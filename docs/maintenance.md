# Maintenance windows

A maintenance window silences alerts for planned work. Checks and metric
collection keep running, and alerts are still recorded in history.

## What a window covers

| Applies to | Muted | Not muted |
| --- | --- | --- |
| Everything | All monitor, SSL certificate, host, process, APM, anomaly and API test alerts | Nothing |
| One monitor | That monitor's down, recovery, escalation and certificate alerts | Everything else |
| One host | That host's offline, threshold, no-data, process, APM and anomaly alerts | Monitors (even ones pointing at that server), API tests, other hosts |

## Effect on alerts and figures

- Monitor checks during a window do not count towards uptime, the failure
  streak, the SLO error budget or escalation timing.
- Threshold, "no data" and process alerts that start during a window are
  delayed, not dropped. See [Delayed alerts](#delayed-alerts).
- A host that is still offline when a window ends is reported then.
- Anomalies detected during a window are not notified later.
- The public status page shows affected monitors as "Under maintenance" and
  lists upcoming windows. Reasons are never shown publicly. Host windows do not
  appear there.
- Monitor pages show an "In maintenance" badge and shade history charts.

## Delayed alerts

An alert that starts during a window is saved in history at once, but its first
notice waits. It is sent after the window ends if the alert is still going on,
even when reminders are off.

| Alert | When the first notice is sent |
| --- | --- |
| Threshold | With the first breaching sample after the window |
| No data | By the next no-data check (every minute), while the host is online |
| Process | With the first breaching sample after the window |

Nothing is sent if the alert was resolved or acknowledged in the meantime, and
no recovery message follows an alert that was never announced. A rule whose
selected notification channels have all been deleted stays silent.

A threshold alert needs a new sample to confirm the breach. If the metric stops
arriving, set a "no data" limit on the rule to hear about that.

## Lifecycle

- A window can last up to 30 days and start up to one year ahead.
- Upcoming windows can be edited or deleted.
- Active windows can be extended or finished with **End now**, which records
  who ended them. Their target cannot change.
- Active and ended windows cannot be deleted, because uptime and SLO figures
  depend on them. Deleting the monitor or host itself removes its windows.

## Recurring windows

Choose **Repeats weekly**, the days, a start time, a time zone and a duration
of up to 24 hours. Select all seven days for a daily window.

- Occurrences are created 14 days ahead as ordinary windows, so each one can be
  edited, extended or deleted (skipped) on its own.
- The first occurrence is the first one that starts after you create the
  schedule.
- The start stays at the same local time across daylight saving changes. A time
  that the clock skips runs an hour later, and a repeated time uses the second.
- **Stop repeating** removes upcoming occurrences, including edited ones. A
  running or past occurrence stays.
- To change a schedule, stop it and create a new one.
- An account can have 50 active schedules.

## API

All routes need authentication.

| Method and path | Purpose |
| --- | --- |
| `GET /api/maintenance-windows?state=&page=&limit=` | List windows with per-state counts |
| `POST /api/maintenance-windows` | Create: `monitor_id` or `host_id` (neither means everything), `reason`, `starts_at`, and `ends_at` or `duration_minutes` |
| `PATCH /api/maintenance-windows/:id` | Edit or extend |
| `POST /api/maintenance-windows/:id/end` | End now |
| `DELETE /api/maintenance-windows/:id` | Delete an upcoming window |
| `GET /api/maintenance-windows/schedules` | List recurring windows |
| `POST /api/maintenance-windows/schedules` | Create: target and `reason` as above, `weekdays` (0 = Sunday), `start_time` (`HH:MM`), `duration_minutes`, `timezone` |
| `DELETE /api/maintenance-windows/schedules/:id` | Stop repeating |

Dates must be ISO 8601 with a time zone, such as `2027-01-31T14:00:00Z`.

## Upgrading an existing database

Run any of these not yet applied, in order, before starting the new backend:

```bash
psql -h localhost -U <db_user> -d pulseiq -f backend/migrations/20261219_process_alert_maintenance.sql
psql -h localhost -U <db_user> -d pulseiq -f backend/migrations/20261219_maintenance_window_history.sql
psql -h localhost -U <db_user> -d pulseiq -f backend/migrations/20261220_maintenance_hosts_and_schedules.sql
```

## Tests

| Area | File (in `backend/tests/` unless shown) |
| --- | --- |
| SLO, host offline, escalation, stale coverage (items 1-4) | `maintenanceCorrectness.integration.test.js`, `slo.test.js` |
| Process alerts and public status page (items 5-6) | `maintenanceVisibility.integration.test.js` |
| Delayed threshold and no-data alerts | `maintenanceDelayedAlerts.integration.test.js` |
| Window API | `maintenanceWindows.integration.test.js` |
| Host and recurring windows | `maintenanceHostsAndSchedules.integration.test.js` |
| Browser flow | `frontend/e2e/maintenance.spec.js` (`npm run test:e2e`) |
