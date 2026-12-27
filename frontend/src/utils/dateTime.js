// Dates and times are shown in the time zone chosen in Configuration, or in the
// browser's when none is chosen.
const KEY = "timezone";

export function getTimeZone() {
  try {
    return localStorage.getItem(KEY) || undefined;
  } catch {
    return undefined;
  }
}

export function setTimeZone(zone) {
  try {
    if (zone) localStorage.setItem(KEY, zone);
    else localStorage.removeItem(KEY);
  } catch {
    // Storage is unavailable: the browser's time zone is used.
  }
}

function format(method, value, locales, options) {
  const date = new Date(value);
  const timeZone = getTimeZone();

  if (!timeZone) return date[method](locales, options);

  try {
    return date[method](locales, { ...options, timeZone });
  } catch {
    // A zone this browser does not know.
    return date[method](locales, options);
  }
}

export const formatDateTime = (value, locales, options) =>
  format("toLocaleString", value, locales, options);

export const formatDate = (value, locales, options) =>
  format("toLocaleDateString", value, locales, options);

export const formatTime = (value, locales, options) =>
  format("toLocaleTimeString", value, locales, options);
