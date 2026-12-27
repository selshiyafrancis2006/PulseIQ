import { useState } from 'react';
import { toSegments } from '../utils/chartSegments';

const WIDTH = 300;
const HEIGHT = 48;
const HOUR_MS = 60 * 60 * 1000;

// Hourly averages over seven days, placed by time.
export default function ResponseTimeChart({ name, points }) {
  const [openedAt] = useState(() => Date.now());
  if (!points.length) {
    return <p className="mt-3 text-xs text-gray-400">No response time data yet</p>;
  }

  const values = points.map(([, ms]) => ms);
  const peak = Math.max(...values, 1);
  const average = Math.round(values.reduce((sum, ms) => sum + ms, 0) / values.length);
  // The page refreshes while open, so newer points move the right edge.
  const end = Math.max(openedAt, Date.parse(points[points.length - 1][0]));
  const start = end - 7 * 24 * HOUR_MS;
  const x = (at) => (Math.max(0, at - start) / (end - start)) * WIDTH;
  const y = (ms) => HEIGHT - 3 - (ms / peak) * (HEIGHT - 6);
  const summary = `average ${average} ms, peak ${Math.max(...values)} ms`;

  return (
    <figure className="mt-3">
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" role="img"
        aria-label={`${name} response time over 7 days: ${summary}`} className="h-12 w-full text-sky-400">
        {toSegments(points).map((segment) => (
          <polyline key={segment[0][0]} fill="none" stroke="currentColor" strokeWidth="1.5"
            strokeLinecap="round" vectorEffect="non-scaling-stroke"
            points={(segment.length > 1 ? segment : [segment[0], segment[0]])
              .map(([at, ms]) => `${x(at).toFixed(1)},${y(ms).toFixed(1)}`).join(' ')} />
        ))}
      </svg>
      <figcaption className="mt-1 text-xs text-gray-400">Response time, last 7 days: {summary}</figcaption>
    </figure>
  );
}
