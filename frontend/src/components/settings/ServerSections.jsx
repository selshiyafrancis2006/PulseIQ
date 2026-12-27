import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import api from "../../services/api";
import SettingsBlock from "./SettingsBlock";

const formatDays = (days) => {
  if (days == null) return "Server default";
  if (days === 0) return "Kept forever";
  return days === 1 ? "1 day" : `${days} days`;
};

export default function ServerSections() {
  const [config, setConfig] = useState(null);
  const [preferences, setPreferences] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;

    Promise.all([
      api.get("/configuration"),
      api.get("/account/preferences"),
    ])
      .then(([configuration, account]) => {
        if (!cancelled) {
          setConfig(configuration.data);
          setPreferences(account.data);
        }
      })
      .catch(() => {
        if (!cancelled) setError("Unable to load configuration.");
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const pending = error ? (
    <p className="text-sm text-red-400">{error}</p>
  ) : (
    <p className="text-sm text-gray-500">Loading...</p>
  );

  return (
    <>
      <SettingsBlock
        title="Data"
        description="How long this server and your account keep your data."
      >
        {config && preferences ? (
          <dl className="grid gap-x-8 gap-y-2 sm:grid-cols-2">
            {config.retention.map(({ label, days }) => (
              <div key={label} className="flex flex-wrap justify-between gap-4 text-sm">
                <dt className="text-gray-400">{label}</dt>
                <dd className="text-right text-white">
                  {label.toLowerCase().includes("log") ? (
                    <>
                      <span>Your period: {formatDays(preferences.log_retention_days ?? days)}</span>
                      <span className="block text-xs text-gray-500">
                        Server: {formatDays(days)}
                      </span>
                    </>
                  ) : formatDays(days)}
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          pending
        )}
      </SettingsBlock>

      <SettingsBlock title="Integrations" description="How data gets in and out of PulseIQ.">
        <ul className="space-y-3 text-sm">
          <li className="flex flex-wrap justify-between gap-2">
            <span className="text-gray-400">Host agents and their API keys</span>
            <Link to="/hosts" className="font-semibold text-emerald-400 hover:underline">
              Manage hosts
            </Link>
          </li>
          <li className="flex flex-wrap justify-between gap-2">
            <span className="text-gray-400">Alert thresholds and rules</span>
            <Link to="/alerts" className="font-semibold text-emerald-400 hover:underline">
              Manage thresholds
            </Link>
          </li>
          <li className="flex flex-wrap justify-between gap-2">
            <span className="text-gray-400">Prometheus exporter (/metrics)</span>
            {config ? (
              <span className="text-white">
                {config.prometheus_enabled ? "Enabled" : "Not enabled on this server"}
              </span>
            ) : (
              <span className="text-gray-500">{error ? "Unknown" : "Loading..."}</span>
            )}
          </li>
        </ul>
      </SettingsBlock>
    </>
  );
}
