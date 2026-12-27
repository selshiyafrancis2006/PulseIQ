# Public status page

Set it up under **Status page** (`/status-page`). Visitors need no account.

## What the page shows

- **Overall status**, from monitor results and open incidents: a `critical` incident means a major outage, `major` a partial outage, `minor` degraded. A major outage is also shown when every service is down.
- **Services** with public names, groups, your order, the last check, and 90 days of uptime (UTC days, maintenance excluded).
- **Response time charts** (optional): hourly averages for 7 days. A break in the line means no data.
- **Incidents**: open ones first, resolved ones for 14 days, everything older under incident history.
- **Scheduled maintenance**. The internal reason is never shown.

Internal monitor names and URLs are not exposed when a public name is set.

## Settings

| Setting | Rule |
| --- | --- |
| Page address | 3–50 lowercase letters, numbers, hyphens. Reserved and taken names are refused. |
| Logo | `https://` image address. Visitors' browsers load it from that host. |
| Accent colour | `#rrggbb`. Link text is lightened automatically if the colour is too dark to read. |
| Support link | `http`, `https` or `mailto:`. |

Use **Preview saved page** to check an unpublished page.

## Email subscriptions

Needs `SMTP_HOST`, `SMTP_FROM` and `APP_URL` (the frontend address), and **Allow email subscriptions** on the page.

- Visitors confirm by email before receiving anything. The link lasts 48 hours.
- Each new incident and each posted update sends one email. Editing or deleting does not.
- Every update email has an unsubscribe link.
- A page holds up to 500 addresses. The settings screen shows how many are confirmed, not who they are.
- Mail is queued in the database and sent every 30 seconds, up to 50 per run, with up to 5 attempts.

## RSS

`/api/public/status/<address>/feed.xml` lists the latest incident updates (open incidents and the last 14 days).

## Caching and limits

Public responses are cached in memory for `STATUS_PAGE_CACHE_SECONDS` (default 15, `0` turns it off). Changes made on the Status page screen clear the cache at once. Monitor results and maintenance changes appear when it expires. With several backend processes, each has its own cache, so an owner change can take that long to reach the others.

Public endpoints allow 120 requests per minute per address. Subscribing allows `STATUS_SUBSCRIBES_PER_MINUTE` (default 3). Behind a reverse proxy set `TRUST_PROXY`.

## Upgrading

Run `backend/migrations/20261230_status_page_tier2.sql` first.
Run `backend/migrations/20261231_status_page_tier3.sql`. It is safe to run again.
## Tests

```
cd backend  && npx jest --runInBand statusPage
cd frontend && npx vitest run StatusPage PublicStatus
cd frontend && npx playwright test status-page
```
