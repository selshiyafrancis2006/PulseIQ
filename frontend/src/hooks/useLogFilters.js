import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";

export const RANGES = [
  ["5m", "Last 5 min"],
  ["15m", "Last 15 min"],
  ["1h", "Last 1 hour"],
  ["6h", "Last 6 hours"],
  ["24h", "Last 24 hours"],
  ["3d", "Last 3 days"],
  ["7d", "Last 7 days"],
];

const DEFAULT_RANGE = "15m";
const LEVELS = ["ALL", "ERROR", "WARN", "INFO", "DEBUG"];
const DEFAULTS = { range: DEFAULT_RANGE, level: "ALL" };

// A text box whose value reaches the URL once typing stops.
function useUrlText(value, name, update) {
  const [draft, setDraft] = useState(value);
  const [seen, setSeen] = useState(value);

  // Back, forward or an opened link changed the URL.
  if (value !== seen) {
    setSeen(value);
    setDraft(value);
  }

  useEffect(() => {
    if (draft === value) return undefined;

    const timer = setTimeout(
      () => update({ [name]: draft }, { replace: true }),
      300
    );

    return () => clearTimeout(timer);
  }, [draft, value, name, update]);

  return [draft, setDraft];
}

// The log filters, stored in the URL so that they can be bookmarked and shared.
export default function useLogFilters() {
  const [query, setQuery] = useSearchParams();

  const update = useCallback(
    (changes, options) =>
      setQuery((previous) => {
        const next = new URLSearchParams(previous);

        Object.entries(changes).forEach(([name, value]) => {
          if (value && value !== DEFAULTS[name]) next.set(name, value);
          else next.delete(name);
        });

        return next;
      }, options),
    [setQuery]
  );

  const read = (name) => query.get(name) || "";

  const range = RANGES.some(([value]) => value === read("range"))
    ? read("range")
    : DEFAULT_RANGE;
  const level = LEVELS.includes(read("level")) ? read("level") : "ALL";
  const host = /^\d+$/.test(read("host")) ? read("host") : "";
  const from = read("from");
  const to = read("to");

  const [search, setSearch] = useUrlText(read("q"), "q", update);
  const [service, setService] = useUrlText(read("service"), "service", update);
  const [source, setSource] = useUrlText(read("source"), "source", update);

  // What the server is asked for: the committed values, not the drafts.
  const params = from || to ? {} : { range };

  if (from) params.from = from;
  if (to) params.to = to;
  if (level !== "ALL") params.level = level;
  if (host) params.host = host;

  [["search", "q"], ["service", "service"], ["source", "source"]].forEach(
    ([param, name]) => {
      const value = read(name).trim();

      if (value) params[param] = value;
    }
  );

  return {
    params,
    range,
    level,
    host,
    search,
    service,
    source,
    // A zoomed window has a fixed start and end.
    zoomed: Boolean(from || to),
    setSearch,
    setService,
    setSource,
    setLevel: (value) => update({ level: value }),
    setHost: (value) => update({ host: value }),
    setRange: (value) => update({ range: value, from: "", to: "" }),
    zoom: (start, end) => update({ from: start, to: end }),
    resetZoom: () => update({ from: "", to: "" }),
  };
}
