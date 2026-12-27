const DAY_MS = 24 * 60 * 60 * 1000;

function barColour(value) {
  if (value === null) return 'bg-[#333]';
  if (value >= 99.9) return 'bg-emerald-500';
  if (value >= 98) return 'bg-yellow-500';
  return 'bg-red-500';
}

// One bar per UTC day, oldest first.
export default function UptimeBars({ name, uptime }) {
  const start = Date.parse(`${uptime.from}T00:00:00Z`);
  const summary = uptime.percent === null
    ? 'No uptime data yet'
    : `${uptime.percent}% uptime`;

  return (
    <div className="mt-4">
      <div role="img" aria-label={`${name}: ${summary} over the last ${uptime.days.length} days`} className="flex h-7 sm:gap-px">
        {uptime.days.map((value, index) => {
          const date = new Date(start + index * DAY_MS).toISOString().slice(0, 10);
          return (
            <span
              key={date}
              title={`${date}: ${value === null ? 'no data' : `${value}% uptime`}`}
              className={`min-w-0 flex-1 rounded-[1px] ${barColour(value)}`}
            />
          );
        })}
      </div>
      <div className="mt-1 flex flex-wrap justify-between gap-x-2 text-xs text-gray-400">
        <span>{uptime.days.length} days ago</span>
        <span>{summary}</span>
        <span>Today</span>
      </div>
    </div>
  );
}
