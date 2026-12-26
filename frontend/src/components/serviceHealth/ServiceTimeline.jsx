const COLORS = {
  Healthy: "bg-emerald-500",
  Degraded: "bg-yellow-500",
  Down: "bg-red-500",
  Maintenance: "bg-sky-500",
  "No data": "bg-gray-700",
};

const hourLabel = (start) =>
  new Date(start).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export default function ServiceTimeline({ timeline = [] }) {
  return (
    <div>
      <ol aria-label="Last 24 hours" className="flex gap-1">
        {timeline.map((bucket) => {
          const label = `${hourLabel(bucket.start)}: ${bucket.status}`;

          return (
            <li
              key={bucket.start}
              title={label}
              aria-label={label}
              className={`h-6 flex-1 rounded-sm ${COLORS[bucket.status] || COLORS["No data"]}`}
            />
          );
        })}
      </ol>

      <div className="flex justify-between mt-2 text-xs text-gray-500">
        <span>24h ago</span>
        <span>Grey means no data</span>
        <span>Now</span>
      </div>
    </div>
  );
}
