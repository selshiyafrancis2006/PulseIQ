import { useEffect, useState } from "react";
import api from "../../services/api";
import { formatDateTime, setTimeZone } from "../../utils/dateTime";
import SettingsBlock from "./SettingsBlock";
import WriteOnly from '../WriteOnly'

const zones = () => Intl.supportedValuesOf?.("timeZone") ?? [];

const field =
  "w-full rounded-lg border border-[#2a2a2a] bg-[#0f0f0f] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500";

export default function PreferencesSection({ onSaved }) {
  const [saved, setSaved] = useState(null);
  const [zone, setZone] = useState("");
  const [days, setDays] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const load = (data) => {
    setSaved(data);
    setZone(data.timezone ?? "");
    setDays(data.log_retention_days ?? "");
    setTimeZone(data.timezone);
  };

  useEffect(() => {
    let cancelled = false;

    api
      .get("/account/preferences")
      .then(({ data }) => {
        if (!cancelled) load(data);
      })
      .catch(() => {
        if (!cancelled) setError("Unable to load preferences.");
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    setError("");

    try {
      const { data } = await api.put("/account/preferences", {
        timezone: zone || null,
        log_retention_days: days === "" ? null : Number(days),
      });
      load(data);
      setMessage("Preferences saved");
      onSaved?.();
    } catch (err) {
      setError(err.response?.data?.error || "Failed to save preferences");
    } finally {
      setBusy(false);
    }
  };

  const max = saved?.server_log_retention_days;

  return (
    <SettingsBlock title="Preferences" description="How PulseIQ shows times and keeps your logs.">
      {!saved ? (
        <p className={`text-sm ${error ? "text-red-400" : "text-gray-500"}`}>
          {error || "Loading..."}
        </p>
      ) : (
        <form onSubmit={save} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="text-sm text-gray-400">
              Time zone
              <select value={zone} onChange={(e) => setZone(e.target.value)} className={`${field} mt-1`}>
                <option value="">Browser default</option>
                {zone && !zones().includes(zone) && <option value={zone}>{zone}</option>}
                {zones().map((name) => (
                  <option key={name} value={name}>{name}</option>
                ))}
              </select>
            </label>

            <label className="text-sm text-gray-400">
              Keep my logs for (days)
              <input
                type="number"
                min="1"
                max={max > 0 ? max : 3650}
                value={days}
                onChange={(e) => setDays(e.target.value)}
                placeholder={max > 0 ? `Server default (${max})` : "Forever"}
                className={`${field} mt-1`}
              />
            </label>
          </div>

          <p className="text-xs text-gray-500">
            Current time: {formatDateTime(Date.now())}. A shorter log period deletes
            older logs at the next hourly cleanup, and they cannot be recovered.
          </p>

          {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
          {message && <p role="status" className="text-sm text-emerald-400">{message}</p>}

          <WriteOnly>
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-emerald-500 disabled:opacity-50"
            >
              {busy ? "Saving..." : "Save preferences"}
            </button>
          </WriteOnly>
        </form>
      )}
    </SettingsBlock>
  );
}
