import { formatTime } from "../../utils/dateTime";
const WIDTH = 480;
const HEIGHT = 160;
const PAD = 8;

const round = (value) => Math.round(value * 100) / 100;

// A small SVG line chart with the threshold and the moment the alert opened.
export default function AlertMetricChart({ chart }) {
  const points = chart.points.map((point) => ({ t: Date.parse(point.t), v: point.v }));

  if (points.length === 0) {
    return (
      <p className="text-sm text-gray-400">
        No samples are stored for this time. They may have been removed by retention.
      </p>
    );
  }

  const triggered = Date.parse(chart.triggered_at);
  const threshold = typeof chart.threshold === "number" ? chart.threshold : null;
  const times = [...points.map((point) => point.t), triggered];
  const values = points.map((point) => point.v);
  if (threshold !== null) values.push(threshold);

  const minT = Math.min(...times);
  const maxT = Math.max(...times);
  const maxV = Math.max(...values);
  const minV = Math.min(0, ...values);
  const x = (t) => PAD + ((t - minT) / (maxT - minT || 1)) * (WIDTH - 2 * PAD);
  const y = (v) => HEIGHT - PAD - ((v - minV) / (maxV - minV || 1)) * (HEIGHT - 2 * PAD);

  const unit = chart.unit || "";
  const sampled = points.map((point) => point.v);
  const summary =
    `${chart.label}: ${points.length} points, ` +
    `lowest ${round(Math.min(...sampled))}${unit}, highest ${round(Math.max(...sampled))}${unit}` +
    (threshold === null ? "" : `, threshold ${round(threshold)}${unit}`);

  return (
    <figure>
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={summary} className="w-full">
        {threshold !== null && (
          <line x1={PAD} x2={WIDTH - PAD} y1={y(threshold)} y2={y(threshold)}
            stroke="#f59e0b" strokeDasharray="6 4" />
        )}
        <line x1={x(triggered)} x2={x(triggered)} y1={PAD} y2={HEIGHT - PAD}
          stroke="#ef4444" />
        <polyline fill="none" stroke="#34d399" strokeWidth="2"
          points={points.map((point) => `${x(point.t)},${y(point.v)}`).join(" ")} />
        {points.length === 1 && (
          <circle cx={x(points[0].t)} cy={y(points[0].v)} r="3" fill="#34d399" />
        )}
      </svg>
      <figcaption className="mt-1 text-xs text-gray-400">
        {summary}. Red line: when the alert opened
        {threshold === null ? "." : "; dashed line: threshold."}
        {" "}
        {formatTime(minT)} to {formatTime(maxT)}.
      </figcaption>
    </figure>
  );
}
