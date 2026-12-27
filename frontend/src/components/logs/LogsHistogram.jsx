import { useRef, useState } from "react";
import { formatDateTime } from "../../utils/dateTime";

// Drawn from the top of a bar to the bottom.
const LEVELS = [
  ["DEBUG", "bg-zinc-500"],
  ["INFO", "bg-blue-500"],
  ["WARN", "bg-yellow-500"],
  ["ERROR", "bg-red-500"],
];

const total = (bucket) =>
  LEVELS.reduce((sum, [level]) => sum + (bucket[level] || 0), 0);

const label = (time) => formatDateTime(time);

export default function LogsHistogram({ data, error, zoomed, onZoom, onResetZoom }) {
  const chartRef = useRef(null);
  const [drag, setDrag] = useState(null);

  const buckets = data?.buckets ?? [];
  const highest = Math.max(1, ...buckets.map(total));
  const matching = buckets.reduce((sum, bucket) => sum + total(bucket), 0);

  const startAt = (event) => {
    const { left, width } = chartRef.current.getBoundingClientRect();
    const index = Math.floor(((event.clientX - left) / width) * buckets.length);

    return buckets[Math.min(buckets.length - 1, Math.max(0, index || 0))].start;
  };

  const down = (event) => {
    if (event.button > 0 || !buckets.length) return;

    event.currentTarget.setPointerCapture?.(event.pointerId);

    const start = startAt(event);

    setDrag({ anchor: start, end: start });
  };

  const move = (event) => {
    if (drag && buckets.length) setDrag({ ...drag, end: startAt(event) });
  };

  const up = (event) => {
    if (!drag || !buckets.length) return;

    const [first, last] = [drag.anchor, startAt(event)].sort();
    // The outer bars may reach past the window that was asked for.
    const from = Math.max(Date.parse(first), Date.parse(data.from));
    const to = Math.min(
      Date.parse(last) + data.stepSeconds * 1000 - 1,
      Date.parse(data.to)
    );

    setDrag(null);

    if (to > from) {
      onZoom(new Date(from).toISOString(), new Date(to).toISOString());
    }
  };

  const selected = (start) => {
    if (!drag) return false;

    const [first, last] = [drag.anchor, drag.end].sort();

    return start >= first && start <= last;
  };

  return (
    <div className="rounded-xl border border-zinc-800 bg-[#111111] p-4">
      <div className="mb-3 flex items-center justify-between gap-4 text-sm">
        <h2 className="font-semibold text-white">
          Log volume
          {data && (
            <span className="ml-2 font-normal text-zinc-500">
              {matching.toLocaleString()} matching
            </span>
          )}
        </h2>

        {zoomed ? (
          <button onClick={onResetZoom} className="text-emerald-400 hover:underline">
            Reset zoom
          </button>
        ) : (
          <span className="text-zinc-500">Drag to zoom</span>
        )}
      </div>

      {!data ? (
        <div className="flex h-24 items-center justify-center text-sm text-zinc-500">
          {error ? "Could not load log volume." : "Loading log volume..."}
        </div>
      ) : (
        <>
          <div
            ref={chartRef}
            data-testid="log-histogram"
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={() => setDrag(null)}
            className="flex h-24 cursor-crosshair touch-pan-y select-none items-stretch gap-px"
          >
            {buckets.map((bucket) => (
              <div
                key={bucket.start}
                title={`${label(bucket.start)}\n${LEVELS.map(
                  ([level]) => `${level}: ${bucket[level]}`
                ).join("\n")}`}
                className={`flex min-w-0 flex-1 flex-col justify-end ${
                  selected(bucket.start) ? "bg-emerald-500/20" : ""
                }`}
              >
                {LEVELS.map(([level, color]) =>
                  bucket[level] > 0 ? (
                    <div
                      key={level}
                      className={`${color} min-h-px`}
                      style={{ height: `${(bucket[level] / highest) * 100}%` }}
                    />
                  ) : null
                )}
              </div>
            ))}
          </div>

          <div className="mt-2 flex justify-between text-xs text-zinc-500">
            <span>{label(data.from)}</span>
            <span>{label(data.to)}</span>
          </div>
        </>
      )}
    </div>
  );
}
