import { useCallback, useEffect, useState } from "react";
import api from "../../services/api";
import { formatDateTime } from "../../utils/dateTime";
import SettingsBlock from "./SettingsBlock";

function formatDetail(detail) {
  if (!detail) return "";

  return detail
    .replace(/\blog_retention_days:\s*(\d+)/g, (_, days) =>
      `Log retention: ${days} ${Number(days) === 1 ? "day" : "days"}`
    )
    .replace(/\blog_retention_days:\s*null\b/g, "Log retention: Server default");
}

export default function HistorySection() {
  const [changes, setChanges] = useState(null);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    api
      .get("/account/history")
      .then(({ data }) => {
        setChanges(Array.isArray(data) ? data : []);
        setError("");
      })
      .catch(() => setError("Unable to load history."));
  }, []);

  useEffect(load, [load]);

  return (
    <SettingsBlock title="Change history" description="The last 50 configuration changes on this account.">
      <button
        type="button"
        onClick={load}
        className="mb-3 rounded-md bg-[#2a2a2a] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#333]"
      >
        Refresh
      </button>

      {error && <p className="text-sm text-red-400">{error}</p>}
      {!changes && !error && <p className="text-sm text-gray-500">Loading...</p>}
      {changes?.length === 0 && <p className="text-sm text-gray-500">No changes yet.</p>}

      {changes?.length > 0 && (
        <ul className="max-h-72 space-y-2 overflow-y-auto text-sm">
          {changes.map((change) => (
            <li key={change.id} className="flex flex-wrap justify-between gap-2">
              <span className="min-w-0 break-words text-white">
                {change.action}
                {change.detail && (
                  <span className="text-gray-400">: {formatDetail(change.detail)}</span>
                )}
              </span>
              <span className="text-xs text-gray-500">{formatDateTime(change.created_at)}</span>
            </li>
          ))}
        </ul>
      )}
    </SettingsBlock>
  );
}
