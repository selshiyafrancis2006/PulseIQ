import { useEffect, useState } from "react";
import api from "../../services/api";
import { formatDateTime } from "../../utils/dateTime";

// Similar messages grouped together. Errors unless another level is chosen.
export default function LogPatterns({ params, onOpen }) {
  const key = JSON.stringify(params);
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState({ key: null, data: null, error: "" });
  const request = `${nonce}|${key}`;

  useEffect(() => {
    const controller = new AbortController();

    api
      .get("/logs/patterns", { params: JSON.parse(key), signal: controller.signal })
      .then(({ data }) => setState({ key: request, data, error: "" }))
      .catch((err) => {
        if (controller.signal.aborted) return;

        setState({
          key: request,
          data: null,
          error: err?.response?.data?.message || "Failed to group logs.",
        });
      });

    return () => controller.abort();
  }, [key, request]);

  const current = state.key === request ? state : null;
  const patterns = current?.data?.patterns ?? [];

  return (
    <div className="h-[60vh] overflow-y-auto rounded-xl border border-zinc-800 bg-[#111111] lg:h-[600px]">
      <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3 text-sm">
        <span className="text-zinc-400">
          {params.level ?? "ERROR"} patterns
          {current?.data?.limited &&
            ` (newest ${current.data.scanned.toLocaleString()} logs)`}
        </span>
        <button
          type="button"
          onClick={() => setNonce((value) => value + 1)}
          className="text-emerald-400 hover:underline"
        >
          Regroup
        </button>
      </div>

      {!patterns.length && (
        <p className="p-6 text-center text-sm text-zinc-500">
          {!current ? "Grouping..." : current.error || "No matching logs."}
        </p>
      )}

      {patterns.map((item) => (
        <button
          key={item.id}
          type="button"
          onClick={() => onOpen(item.id)}
          className="flex w-full gap-4 border-b border-zinc-800 px-4 py-3 text-left hover:bg-zinc-900"
        >
          <span className="w-12 shrink-0 text-right text-sm font-semibold text-white">
            {item.count}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block break-words font-mono text-xs text-zinc-200">
              {item.pattern}
            </span>
            <span className="text-xs text-zinc-500">
              Last seen {formatDateTime(item.last_seen)}
            </span>
          </span>
        </button>
      ))}
    </div>
  );
}
