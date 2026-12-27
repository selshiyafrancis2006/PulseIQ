import { formatDateTime } from "../../utils/dateTime";
const COLORS = {
  Healthy: "bg-emerald-500",
  Degraded: "bg-yellow-500",
  Down: "bg-red-500",
  Maintenance: "bg-sky-500",
  "No data": "bg-gray-700",
};

const RANGE_LABELS = {
  "1h": ["Last hour", "1h ago"],
  "24h": ["Last 24 hours", "24h ago"],
  "7d": ["Last 7 days", "7d ago"],
};

const bucketLabel = (start, range) =>
  formatDateTime(start, undefined, {
    ...(range === "7d" && { month: "short", day: "numeric" }),
    hour: "2-digit",
    minute: "2-digit",
  });

export default function ServiceTimeline({ timeline = [], range = "24h" }) {
  const [title, from] = RANGE_LABELS[range];

  return (
    <div>
      <ol aria-label={title} className="flex gap-1">
        {timeline.map((bucket) => {
          const label = `${bucketLabel(bucket.start, range)}: ${bucket.status}`;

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
        <span>{from}</span>
        <span>Grey means no data</span>
        <span>Now</span>
      </div>
    </div>
  );
}
