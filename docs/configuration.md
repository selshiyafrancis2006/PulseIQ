# Configuration

The Configuration page (`/settings`).

## Account

Change your password (signs out your other sessions) or delete your account.
Emails are not case-sensitive. Passwords need at least 8 characters.

## Notification channels

Slack, webhook and email, at most 10. Destinations are never shown again after
saving. An email address receives nothing until its code is entered. Each channel
shows the result of its last delivery.

### Verifying webhook signatures

Each new webhook channel gets a secret, shown once. For a channel made earlier,
press "Generate secret". Every request then carries:

```
X-PulseIQ-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "t.body">
```

Compute the HMAC over the raw request body, before parsing it:

```js
const crypto = require('crypto');

function isFromPulseIQ(rawBody, header, secret) {
    const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header || '');
    if (!match || Math.abs(Date.now() / 1000 - match[1]) > 300) return false;

    const expected = crypto
        .createHmac('sha256', secret)
        .update(`${match[1]}.${rawBody}`)
        .digest();

    return crypto.timingSafeEqual(expected, Buffer.from(match[2], 'hex'));
}
```

System alerts configured with environment variables are not signed.

## Preferences

- **Time zone:** used for times in the signed-in app, and in Slack and email
  messages. Webhook JSON stays in ISO 8601. The public status page uses each
  visitor's own zone. Date and time inputs (such as maintenance windows) are
  still entered in the browser's zone.
- **Log retention:** a shorter period than the server's `LOG_RETENTION_DAYS`.
  Older logs are deleted at the next hourly cleanup.

## Change history

The page lists the last 50 changes to your password, preferences and channels,
and host key regeneration and deletion. Secrets, URLs and email addresses are
never recorded. The newest 200 entries are kept.

## Environment variables

See `backend/.env.example`.

## Database

On an existing database run these in order, then restart the backend:

```
backend/migrations/20261228_configuration_tier2.sql
backend/migrations/20261229_configuration_tier3.sql
```
