const HOUR_MS = 60 * 60 * 1000;

// Splits the points wherever an hour is missing, so the line shows the gap.
export function toSegments(points) {
  const segments = [];
  let previous = null;
  points.forEach(([time, ms]) => {
    const at = Date.parse(time);
    if (previous === null || at - previous > 1.5 * HOUR_MS) segments.push([]);
    segments[segments.length - 1].push([at, ms]);
    previous = at;
  });
  return segments;
}
