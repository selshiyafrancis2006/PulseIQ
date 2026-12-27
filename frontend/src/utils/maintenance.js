import { formatDateTime } from "./dateTime";
// Helpers for the maintenance windows page.
// The API wants exactly one of ends_at or duration_minutes; this UI always
// sends duration_minutes, plus starts_at only for a scheduled window.

export const DURATION_PRESETS = [
  { value: 15, label: '15 minutes' },
  { value: 30, label: '30 minutes' },
  { value: 60, label: '1 hour' },
  { value: 120, label: '2 hours' },
  { value: 480, label: '8 hours' },
  { value: 1440, label: '24 hours' },
];

export const MAX_DURATION_MINUTES = 30 * 24 * 60;
export const MAX_REASON_LENGTH = 200;
export const MAX_RECURRING_MINUTES = 24 * 60;
// Index is the day number the API uses (0 = Sunday).
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// The "Applies to" value: '' for everything, a monitor id, or 'host:<id>'.
function scopeFields(value) {
  if (value.startsWith('host:')) {
    return { monitor_id: null, host_id: Number(value.slice(5)) };
  }
  return { monitor_id: value === '' ? null : Number(value) };
}

export function scopeName(item) {
  if (item.host_id != null) return `Host: ${item.host_name}`;
  return item.monitor_name || 'Everything';
}

export function localTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

export function timeZoneOptions() {
  const supported = Intl.supportedValuesOf?.('timeZone') || [];
  return [...new Set([localTimeZone(), 'UTC', ...supported])];
}

// Returns { ok: true, payload } or { ok: false, error }.
export function buildWindowPayload(form, now = Date.now()) {
  const minutes =
    form.durationChoice === 'custom'
      ? Number(form.customMinutes)
      : Number(form.durationChoice);

  if (
    !Number.isInteger(minutes) ||
    minutes < 1 ||
    minutes > MAX_DURATION_MINUTES
  ) {
    return {
      ok: false,
      error: `Duration must be a whole number of minutes between 1 and ${MAX_DURATION_MINUTES}.`,
    };
  }

  const reason = (form.reason || '').trim();

  if (reason.length > MAX_REASON_LENGTH) {
    return {
      ok: false,
      error: `Reason can be at most ${MAX_REASON_LENGTH} characters.`,
    };
  }

  const payload = {
    ...scopeFields(form.monitorId),
    duration_minutes: minutes,
  };

  if (reason) payload.reason = reason;

  if (form.startMode === 'later') {
    const start = new Date(form.startsAt);

    if (!form.startsAt || Number.isNaN(start.getTime())) {
      return { ok: false, error: 'Choose a start date and time.' };
    }

    if (start.getTime() <= now) {
      return { ok: false, error: 'The start time must be in the future.' };
    }

    payload.starts_at = start.toISOString();
  }

  return { ok: true, payload };
}

// Payload for a weekly recurring window.
export function buildSchedulePayload(form) {
  // Reuses the duration and reason checks of a one-off window.
  const built = buildWindowPayload({ ...form, startMode: 'now' });
  if (!built.ok) return built;

  if (built.payload.duration_minutes > MAX_RECURRING_MINUTES) {
    return { ok: false, error: 'A recurring window can last at most 24 hours.' };
  }
  if (form.weekdays.length === 0) {
    return { ok: false, error: 'Choose at least one day.' };
  }
  if (!form.startTime) {
    return { ok: false, error: 'Choose a start time.' };
  }

  return {
    ok: true,
    payload: {
      ...built.payload,
      weekdays: [...form.weekdays].sort((a, b) => a - b),
      start_time: form.startTime,
      timezone: form.timezone,
    },
  };
}

export function formatWindowDate(value) {
  if (!value) return '-';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '-' : formatDateTime(date);
}

// What each kind of window silences. Shown under the "Applies to" field.
export const EVERYTHING_MUTES =
  'Mutes every alert: uptime monitors and SSL certificates, hosts (offline, thresholds and no data), processes, APM, anomalies and API tests.';
export const ONE_HOST_MUTES =
  "Mutes only this server's alerts (offline, thresholds and no data, processes, APM and anomalies). Uptime monitors and API tests keep alerting.";
export const ONE_MONITOR_MUTES =
  "Mutes only this monitor's alerts (down, recovery, escalations and SSL certificate). Everything else keeps alerting.";

// Time ranges to shade on a chart. History APIs may return newest-first,
// so sort a copy chronologically without changing the caller's data.
export function maintenanceRanges(samples) {
  const ordered = [...samples].sort(
    (a, b) =>
      new Date(a.checked_at).getTime() - new Date(b.checked_at).getTime()
  );
  const times = ordered.map((item) => new Date(item.checked_at).getTime());
  const ranges = [];
  let start = null;

  ordered.forEach((item, index) => {
    if (!item.had_maintenance) return;

    if (start === null) start = index;

    if (ordered[index + 1]?.had_maintenance) return;

    ranges.push({
      x1: start > 0 ? (times[start - 1] + times[start]) / 2 : times[start],
      x2:
        index < ordered.length - 1
          ? (times[index] + times[index + 1]) / 2
          : times[index],
    });
    start = null;
  });

  return ranges;
}
// Value for a datetime-local input, in the browser's time zone.
export function toDateTimeInput(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

export function buildEditForm(item) {
  return {
    monitorId:
      item.host_id != null
        ? `host:${item.host_id}`
        : item.monitor_id === null
          ? ''
          : String(item.monitor_id),
    reason: item.reason || '',
    startsAt: toDateTimeInput(item.starts_at),
    endsAt: toDateTimeInput(item.ends_at),
  };
}

// Sends only what changed: the inputs drop seconds, so resending an untouched
// time would move it. Returns { ok, payload } or { ok: false, error }.
export function buildUpdatePayload(form, item) {
  const original = buildEditForm(item);
  const payload = {};

  if (form.monitorId !== original.monitorId) {
    Object.assign(
      payload,
      scopeFields(form.monitorId),
      // "Everything" has to clear a host target as well.
      form.monitorId === '' && item.host_id != null ? { host_id: null } : null
    );
  }

  const reason = form.reason.trim();
  if (reason !== original.reason) payload.reason = reason || null;

  for (const [field, key] of [['startsAt', 'starts_at'], ['endsAt', 'ends_at']]) {
    if (form[field] === original[field]) continue;

    const date = new Date(form[field]);
    if (Number.isNaN(date.getTime())) {
      return { ok: false, error: 'Enter a complete date and time.' };
    }
    payload[key] = date.toISOString();
  }

  if (Object.keys(payload).length === 0) {
    return { ok: false, error: 'Nothing has changed.' };
  }

  return { ok: true, payload };
}
