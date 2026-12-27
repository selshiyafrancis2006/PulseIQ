# API Tests

Multi-step HTTP checks (page: **API Tests**). A test has 1 to 10 steps that run in order and stop at the first failure.

## Steps

```json
[
  {
    "name": "Login",
    "method": "POST",
    "url": "https://api.example.com/login",
    "body": { "user": "monitor", "password": "{{PASSWORD}}" },
    "extract": { "token": "data.token" }
  },
  {
    "method": "GET",
    "url": "https://api.example.com/me",
    "headers": { "Authorization": "Bearer {{token}}" },
    "timeout_ms": 5000,
    "assertions": {
      "status": { "min": 200, "max": 299 },
      "max_response_time_ms": 800,
      "headers_contain": { "content-type": "json" },
      "body": { "data.active": true },
      "body_exists": { "data.id": true }
    }
  }
]
```

| Assertion | Passes when |
| --- | --- |
| `status` | The status equals a number, or is inside `{ "min", "max" }`. Without it, only 2xx passes. |
| `max_response_time_ms` | The response took no longer than this. |
| `headers`, `headers_contain`, `headers_exist` | A response header equals a string, contains it, or is present (`true`) or absent (`false`). Names ignore case. |
| `body` | A JSON field (dot path) deeply equals the value. |
| `body_contains` | A string field contains the text, or an array field contains the element. |
| `body_exists` | A JSON field is present (`true`) or absent (`false`). |
| `text_contains` | The raw response text contains the string. |

Unknown fields are rejected. `{{name}}` inserts an extracted value or a secret variable. Secret variables are stored encrypted (`API_TEST_ENCRYPTION_KEY`, falling back to `NOTIFICATION_ENCRYPTION_KEY`) and are never returned. Header and body values are never saved in run results.

## Schedules and alerts

- Each test can run every 60 seconds to 24 hours, and can be switched off at any time.
- After the chosen number of failed scheduled runs in a row, one failure message goes to all of your active notification channels. The next passing run sends one recovery message.
- Account-wide maintenance windows (no monitor selected) mute messages. A failure that continues past the window is reported after it ends; one that recovers inside it is never reported.
- A message that no channel accepts is retried after the next scheduled run.
- Manual runs never send messages. A scheduled run is skipped while the same test is already running.

## Limits and history

| Setting | Default |
| --- | --- |
| `API_TEST_SCHEDULER_CONCURRENCY` (1 to 5) | 3 |
| `API_TEST_MAX_PER_USER` | 50 |
| `API_TEST_RUN_LIMIT_PER_MINUTE` (manual runs) | 10 |
| `API_TEST_RUN_RETENTION_DAYS` | 30 |
| `API_TEST_MAX_RUNS_PER_TEST` | 200 |

A step may take up to 30 seconds and a whole run up to 60 seconds. Pass rate and duration trends come from hourly totals kept for 90 days, so they are not affected by the run history cap.

## Endpoints

All require a JWT. Base path: `/api/api-tests`.

| Method and path | Purpose |
| --- | --- |
| `GET /`, `POST /` | List or create tests |
| `GET /:id`, `PATCH /:id`, `DELETE /:id` | Read, update or delete a test |
| `POST /:id/run` | Run now |
| `GET /:id/runs?limit=&before=` | Run history, newest first |
| `GET /:id/trends?range=24h\|7d\|30d` | Pass rate and duration over time |

Schedule fields accepted on create and update: `schedule_enabled`, `interval_seconds`, `notify_enabled`, `failure_threshold`.

## Upgrading an existing database

```bash
psql -d <database> -f backend/migrations/20261213_api_test_secrets_and_history.sql
psql -d <database> -f backend/migrations/20261214_api_test_scheduling.sql
```
