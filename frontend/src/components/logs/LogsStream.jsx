import LogCard from "./LogCard";

export default function LogsStream({
  logs,
  loading,
  hasMore,
  loadingMore,
  onLoadMore,
  selectedLog,
  onSelect,
}) {
  if (!logs.length) {
    return (
      <div className="flex h-[60vh] lg:h-[600px] items-center justify-center rounded-xl border border-zinc-800 bg-[#111111]">
        <p className="text-zinc-500">
          {loading ? "Loading logs..." : "No logs found."}
        </p>
      </div>
    );
  }

  return (
    <div className="h-[60vh] lg:h-[600px] overflow-y-auto rounded-xl border border-zinc-800 bg-[#111111]">
      <div className="divide-y divide-zinc-800">
        {logs.map((log) => (
          <LogCard
            key={log.id}
            log={log}
            selected={
              selectedLog?.id === log.id
            }
            onSelect={onSelect}
          />
        ))}
      </div>

      {hasMore && (
        <button
          onClick={onLoadMore}
          disabled={loadingMore}
          className="w-full px-4 py-3 text-sm text-emerald-400 transition hover:bg-zinc-900 disabled:text-zinc-500"
        >
          {loadingMore ? "Loading..." : "Load older logs"}
        </button>
      )}
    </div>
  );
}
