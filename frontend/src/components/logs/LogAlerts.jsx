import { useCallback, useEffect, useState } from "react";
import api from "../../services/api";
import WriteOnly from '../WriteOnly'

const input =
  "rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-sm text-white outline-none focus:border-emerald-500";

const FILTERS = ["level", "service", "source", "host", "search"];

const describe = (filters) =>
  Object.entries(filters)
    .map(([name, value]) => `${name}=${value}`)
    .join(", ") || "all logs";

const messageFrom = (err) =>
  err?.response?.data?.message || "Log alert request failed.";

// Alerts on the current filters. The time range is replaced by the window.
export default function LogAlerts({ params }) {
  const [rules, setRules] = useState(null);
  const [error, setError] = useState("");
  const [form, setForm] = useState({ name: "", threshold: "20", window: "5" });

  const load = useCallback(
    () =>
      api
        .get("/logs/alerts")
        .then(({ data }) => setRules(data))
        .catch((err) => setError(messageFrom(err))),
    []
  );

  useEffect(() => {
    load();
  }, [load]);

  const filters = Object.fromEntries(
    FILTERS.filter((name) => params[name]).map((name) => [name, params[name]])
  );

  const run = async (action) => {
    setError("");

    try {
      await action();
      await load();
    } catch (err) {
      setError(messageFrom(err));
    }
  };

  const create = (event) => {
    event.preventDefault();
    run(async () => {
      await api.post("/logs/alerts", {
        name: form.name,
        threshold: Number(form.threshold),
        window_minutes: Number(form.window),
        filters,
      });
      setForm({ ...form, name: "" });
    });
  };

  const field = (name, label, props) => (
    <label className="flex flex-col gap-1 text-xs text-zinc-400">
      {label}
      <input
        required
        {...props}
        value={form[name]}
        onChange={(e) => setForm({ ...form, [name]: e.target.value })}
        className={input}
      />
    </label>
  );

  return (
    <div className="space-y-3 rounded-xl border border-zinc-800 bg-[#111111] p-4">
      <p className="text-sm text-zinc-400">
        Notify your channels about: <span className="text-white">{describe(filters)}</span>
      </p>

      <WriteOnly>
        <form onSubmit={create} className="flex flex-wrap items-end gap-3">
          {field("name", "Name", { maxLength: 100 })}
          {field("threshold", "More than", { type: "number", min: 0 })}
          {field("window", "In minutes", { type: "number", min: 1, max: 60 })}
          <button
            type="submit"
            className="rounded-lg bg-emerald-600 px-4 py-1.5 text-sm text-white hover:bg-emerald-500"
          >
            Create alert
          </button>
        </form>
      </WriteOnly>

      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}

      {rules?.length === 0 && <p className="text-sm text-zinc-500">No log alerts yet.</p>}

      {rules?.map((rule) => (
        <div
          key={rule.id}
          className="flex flex-wrap items-center gap-3 border-t border-zinc-800 pt-3 text-sm"
        >
          <span className={rule.firing ? "text-red-400" : "text-emerald-400"}>
            {rule.firing ? "Firing" : "OK"}
          </span>
          <span className="font-medium text-white">{rule.name}</span>
          <span className="text-zinc-500">
            more than {rule.threshold} in {rule.window_minutes} min · {describe(rule.filters)}
            {rule.last_count != null && ` · last count ${rule.last_count}`}
          </span>
          <WriteOnly>
            <button
              type="button"
              aria-label={`Delete ${rule.name}`}
              onClick={() => run(() => api.delete(`/logs/alerts/${rule.id}`))}
              className="ml-auto text-zinc-400 hover:text-red-400"
            >
              Delete
            </button>
          </WriteOnly>
        </div>
      ))}
    </div>
  );
}
