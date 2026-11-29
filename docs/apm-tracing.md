# APM tracing

The APM middleware records one trace per request and, for the requests it keeps,
the spans inside it (outbound calls, database queries, custom code) plus any
exception.

## Setup

```js
const pulseiqApm = require('./apm-middleware');

app.use(pulseiqApm({
  backendUrl: 'http://localhost:5000',
  apiKey: '<host API key>',
  pg: require('pg'),            // optional: trace database queries
  traceSampleRate: 0.1          // optional, default 0.1
}));

// ...your routes...

app.use(pulseiqApm.errorHandler()); // after the routes: records exceptions
```

Custom spans:

```js
const rows = await pulseiqApm.span('load-report', () => loadReport(id));
```

## What gets traced

- **Trace context**: every request gets a `trace_id` and `span_id`. An incoming
  W3C `traceparent` header is honored, and outbound `http`, `https` and
  `fetch` calls carry a `traceparent` for the downstream service.
- **Spans**: kinds `http` (the request), `outbound`, `db` and `custom`.
  SQL is stored with literals replaced by `?`, and query strings are removed
  from outbound URLs. At most 50 spans are kept per request.
- **Exceptions**: class, message and a truncated stack. The Errors section on the
  APM page groups them (count, first seen, last seen).

## Sampling

Tail-based: span detail is always kept for errors (5xx, captured exceptions,
aborted requests, failed spans) and slow requests, and for a random share of
everything else. Request-level traces (used for latency and error rates) are
sent either way.

| Option | Env var | Default |
| --- | --- | --- |
| `traceSampleRate` | `PULSEIQ_TRACE_SAMPLE_RATE` | `0.1` |
| `traceSlowMs` | `PULSEIQ_TRACE_SLOW_MS` | `1000` |

## Retention

Spans and exceptions are deleted after `TRACE_RETENTION_DAYS` (default 7) by a
daily job.

## API

- `GET /api/apm/traces/:ref?host_id=` - one trace with spans and exceptions.
  `ref` is a 32-hex trace id or the row id from Recent Requests.
- `GET /api/apm/errors?host_id=&range=1h|6h|24h|7d&limit=` - grouped exceptions.
