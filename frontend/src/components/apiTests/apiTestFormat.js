import { API_BASE_URL } from '../../config/api'
import { formatDateTime } from '../../utils/dateTime'

const API = `${API_BASE_URL}/api/api-tests`;

const NEW_STEP = {
  method: 'GET',
  url: 'https://example.com',
  headers: {},
  timeout_ms: 10000,
  assertions: { status: 200 },
};

const DEFAULT_SCHEDULE = {
  schedule_enabled: false,
  interval_seconds: 300,
  notify_enabled: true,
  failure_threshold: 1,
};

const scheduleOf = (test) => Object.fromEntries(
  Object.entries(DEFAULT_SCHEDULE).map(([key, fallback]) => [key, test[key] ?? fallback]),
);

function prettyJson(value) {
  return JSON.stringify(value ?? {}, null, 2);
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : formatDateTime(date);
}

function duration(value) {
  if (value == null) return '—';
  return value < 1000 ? `${value} ms` : `${(value / 1000).toFixed(2)} s`;
}

// The API sends durationMs; older stored runs may carry duration_ms.
function stepDuration(result) {
  return result.durationMs ?? result.duration_ms ?? null;
}

const FAILURE_TITLES = {
  TIMEOUT: 'Timed out',
  RUN_LIMIT: 'Run time limit reached',
  DNS: 'DNS lookup failed',
  BLOCKED_ADDRESS: 'Blocked address',
  INVALID_URL: 'Invalid URL',
  MISSING_VARIABLE: 'Missing variable',
  CONNECTION_REFUSED: 'Connection refused',
  TLS: 'Secure connection failed',
  TOO_MANY_REDIRECTS: 'Too many redirects',
  REDIRECT_BLOCKED: 'Redirect blocked',
  RESPONSE_TOO_LARGE: 'Response too large',
  SECRET_CONFLICT: 'Secret variable conflict',
  REQUEST_FAILED: 'Request failed',
  CONFIGURATION: 'Test could not run',
};

const BODY_REASONS = {
  not_found: 'field not found in the response',
  mismatch: 'value does not match',
  unexpected: 'present but should not be',
  response_not_json: 'the response was not JSON',
};

const CHECK_LABELS = {
  body: 'Body',
  body_contains: 'Body contains',
  body_exists: 'Body field',
  header: 'Header',
  header_contains: 'Header contains',
  header_exists: 'Header presence',
  text_contains: 'Response text',
};

function assertionText(assertion) {
  if (assertion.type === 'status') {
    return `Status: expected ${assertion.expected}, got ${assertion.actual}`;
  }
  if (assertion.type === 'response_time') {
    return `Response time: limit ${assertion.expected} ms, took ${assertion.actual} ms`;
  }
  if (CHECK_LABELS[assertion.type]) {
    const target = assertion.path ?? assertion.name;
    const label = `${CHECK_LABELS[assertion.type]}${target ? ` "${target}"` : ''}`;
    return `${label}${assertion.passed ? ' matches' : `: ${BODY_REASONS[assertion.reason] ?? 'check failed'}`}`;
  }
  if (assertion.type === 'extract') {
    return `Extract "${assertion.path}"${assertion.passed ? '' : `: ${BODY_REASONS[assertion.reason] ?? 'check failed'}`}`;
  }
  return assertion.type;
}

// One line describing why a stored run failed (or nothing for a pass).
function runSummary(run) {
  if (run.status === 'passed' || !Array.isArray(run.results)) return '';
  const failed = run.results.find((result) => !result.passed);
  if (!failed) return '';
  const label = `Step ${failed.step ?? '?'}`;
  if (failed.error) return `${label}: ${failed.error}`;
  const assertion = (failed.assertions ?? []).find((item) => !item.passed);
  return assertion ? `${label}: ${assertionText(assertion)}` : `${label} failed`;
}

async function readResponse(response) {
  if (response.status === 204) return null;
  const text = await response.text();
  if (!text) return null;

  try {
    return JSON.parse(text);
  } catch {
    return { error: text };
  }
}

export { API, NEW_STEP, DEFAULT_SCHEDULE, scheduleOf, prettyJson, formatDate, duration, stepDuration, FAILURE_TITLES, assertionText, runSummary, readResponse }
