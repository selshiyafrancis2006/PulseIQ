// Converts between the JSON step definition and the editable form draft.

export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

// value: 'none' = no target, 'path'/'name' = needs a field path or header name.
export const CHECK_TYPES = [
  { type: 'status', label: 'Status equals', value: 'number' },
  { type: 'status_range', label: 'Status in range', value: 'range' },
  { type: 'max_response_time_ms', label: 'Response time at most (ms)', value: 'number' },
  { type: 'body', label: 'Body field equals', target: 'Field path', value: 'json' },
  { type: 'body_contains', label: 'Body field contains', target: 'Field path', value: 'json' },
  { type: 'body_exists', label: 'Body field exists', target: 'Field path', value: 'boolean' },
  { type: 'headers', label: 'Header equals', target: 'Header name', value: 'text' },
  { type: 'headers_contain', label: 'Header contains', target: 'Header name', value: 'text' },
  { type: 'headers_exist', label: 'Header exists', target: 'Header name', value: 'boolean' },
  { type: 'text_contains', label: 'Response text contains', value: 'text' },
];

const KNOWN_FIELDS = [
  'name', 'method', 'url', 'headers', 'body', 'timeout_ms', 'assertions', 'extract',
];

const isObject = (value) =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function parses(text) {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

// A string that looks like JSON ("42") is quoted so it stays a string.
export function formatValue(value) {
  return typeof value === 'string' && !parses(value) ? value : JSON.stringify(value);
}

export function parseValue(text) {
  return parses(text) ? JSON.parse(text) : text;
}

// Returns null when the form cannot show the step without losing something.
export function toDraft(step) {
  if (!isObject(step) || Object.keys(step).some((key) => !KNOWN_FIELDS.includes(key))) {
    return null;
  }

  const { headers = {}, assertions = {}, extract = {}, body } = step;
  if (![headers, assertions, extract].every(isObject)) return null;

  const checks = [];

  for (const [key, value] of Object.entries(assertions)) {
    if (key === 'status' && isObject(value)) {
      checks.push({ type: 'status_range', target: '', value: `${value.min}-${value.max}` });
      continue;
    }

    const info = CHECK_TYPES.find((item) => item.type === key);
    if (!info) return null;

    if (!info.target) {
      checks.push({ type: key, target: '', value: String(value) });
      continue;
    }

    if (!isObject(value)) return null;

    for (const [target, expected] of Object.entries(value)) {
      checks.push({
        type: key,
        target,
        value: info.value === 'json' ? formatValue(expected) : String(expected),
      });
    }
  }

  const textBody = typeof body === 'string';

  return {
    name: step.name ?? '',
    method: String(step.method ?? 'GET').toUpperCase(),
    url: step.url ?? '',
    timeout: step.timeout_ms === undefined ? '' : String(step.timeout_ms),
    headers: Object.entries(headers).map(([key, value]) => ({ key, value: String(value) })),
    bodyMode: body === undefined ? 'none' : textBody ? 'text' : 'json',
    bodyText: body === undefined ? '' : textBody ? body : JSON.stringify(body, null, 2),
    checks,
    extract: Object.entries(extract).map(([key, value]) => ({ key, value: String(value) })),
  };
}

function pairs(rows, label) {
  const result = {};

  for (const { key, value } of rows) {
    if (!key.trim() && !value) continue;
    if (!key.trim()) throw new Error(`${label}: enter a name for every row.`);
    if (Object.hasOwn(result, key.trim())) {
      throw new Error(`${label}: "${key.trim()}" is listed twice.`);
    }
    result[key.trim()] = value;
  }

  return result;
}

function wholeNumber(text, label) {
  if (!/^\d+$/.test(text.trim())) throw new Error(`${label} must be a whole number.`);
  return Number(text);
}

// Throws an Error with a readable message when the draft is incomplete.
export function fromDraft(draft) {
  const step = {};

  if (draft.name) step.name = draft.name;
  step.method = draft.method;
  step.url = draft.url;

  const headers = pairs(draft.headers, 'Headers');
  if (Object.keys(headers).length) step.headers = headers;

  if (draft.bodyMode === 'text') step.body = draft.bodyText;
  if (draft.bodyMode === 'json') {
    if (!parses(draft.bodyText)) throw new Error('The request body is not valid JSON.');
    step.body = JSON.parse(draft.bodyText);
  }

  if (draft.timeout.trim()) step.timeout_ms = wholeNumber(draft.timeout, 'Timeout');

  const assertions = {};

  for (const check of draft.checks) {
    const info = CHECK_TYPES.find((item) => item.type === check.type);
    const key = check.type === 'status_range' ? 'status' : check.type;

    if (!info.target) {
      if (Object.hasOwn(assertions, key)) {
        throw new Error(`Checks: only one "${info.label}" check is allowed.`);
      }

      if (info.value === 'range') {
        const match = /^\s*(\d{3})\s*-\s*(\d{3})\s*$/.exec(check.value);
        if (!match) throw new Error('Status range must look like 200-299.');
        assertions[key] = { min: Number(match[1]), max: Number(match[2]) };
      } else if (info.value === 'number') {
        assertions[key] = wholeNumber(check.value, info.label);
      } else {
        if (!check.value) throw new Error(`${info.label}: enter a value.`);
        assertions[key] = check.value;
      }
      continue;
    }

    const target = check.target.trim();
    if (!target) throw new Error(`${info.label}: enter a ${info.target.toLowerCase()}.`);
    assertions[key] ??= {};
    if (Object.hasOwn(assertions[key], target)) {
      throw new Error(`Checks: "${target}" is checked twice.`);
    }

    assertions[key][target] = info.value === 'boolean'
      ? check.value !== 'false'
      : info.value === 'json' ? parseValue(check.value) : check.value;
  }

  if (Object.keys(assertions).length) step.assertions = assertions;

  const extract = pairs(draft.extract, 'Extract');
  if (Object.keys(extract).length) step.extract = extract;

  return step;
}

// The drafts for a steps JSON text, or null if only JSON mode can show it.
export function draftsFromText(text) {
  try {
    const steps = JSON.parse(text);
    if (!Array.isArray(steps)) return null;
    const drafts = steps.map(toDraft);
    return drafts.every(Boolean) ? drafts : null;
  } catch {
    return null;
  }
}
