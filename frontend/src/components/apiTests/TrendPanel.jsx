import { useEffect, useState } from 'react';
import { formatDateTime } from "../../utils/dateTime";

const RANGES = [['24h', '24 hours'], ['7d', '7 days'], ['30d', '30 days']];

const formatMs = (value) => {
  if (value == null) return '—';
  return value < 1000 ? `${value} ms` : `${(value / 1000).toFixed(2)} s`;
};

function Bars({ title, points, heightFor, labelFor, colorFor }) {
  return (
    <div>
      <p className="mb-2 text-xs text-gray-500">{title}</p>
      <div role="img" aria-label={title} className="flex h-20 items-end gap-1">
        {points.map((point) => (
          <div
            key={point.start}
            title={`${formatDateTime(point.start)}: ${labelFor(point)}`}
            className={`min-w-[4px] flex-1 rounded-t ${colorFor(point)}`}
            style={{ height: `${Math.max(4, heightFor(point))}%` }}
          />
        ))}
      </div>
    </div>
  );
}

// `refreshKey` changes when a new run should be reflected.
export default function TrendPanel({ testId, request, refreshKey }) {
  const [range, setRange] = useState('24h');
  const [result, setResult] = useState({ key: '', trend: null, error: '' });
  const key = `${testId}:${range}`;

  useEffect(() => {
    let cancelled = false;

    request(`/${testId}/trends?range=${range}`)
      .then((trend) => {
        if (!cancelled) setResult({ key, trend, error: '' });
      })
      .catch((error) => {
        if (!cancelled) setResult({ key, trend: null, error: error.message });
      });

    return () => { cancelled = true; };
  }, [testId, range, key, refreshKey, request]);

  // Never show another test's or range's numbers while loading.
  const { trend, error } = result.key === key ? result : { trend: null, error: '' };
  const points = trend?.points ?? [];
  const slowest = Math.max(1, ...points.map((point) => point.avg_duration_ms ?? 0));

  return (
    <section className="rounded-xl border border-white/10 bg-[#111315] p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Trends</h2>
        <select
          aria-label="Trend range"
          value={range}
          onChange={(event) => setRange(event.target.value)}
          className="rounded-lg border border-white/10 bg-[#090a0b] px-3 py-2 text-sm text-white"
        >
          {RANGES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </div>

      {error ? (
        <p className="text-sm text-red-300">Unable to load trends: {error}</p>
      ) : !trend ? (
        <p className="text-sm text-gray-500">Loading trends…</p>
      ) : !trend.total_runs ? (
        <p className="text-sm text-gray-500">No runs in this period.</p>
      ) : (
        <div className="space-y-4">
          <dl className="grid grid-cols-3 gap-3">
            {[
              ['Pass rate', `${trend.pass_rate}%`],
              ['Average duration', formatMs(trend.avg_duration_ms)],
              ['Runs', trend.total_runs],
            ].map(([label, value]) => (
              <div key={label} className="rounded-lg border border-white/5 bg-white/[0.03] p-3">
                <dt className="text-xs text-gray-500">{label}</dt>
                <dd className="mt-1 text-lg font-semibold">{value}</dd>
              </div>
            ))}
          </dl>
          <Bars
            title={`Pass rate per ${trend.bucket}`}
            points={points}
            heightFor={(point) => point.pass_rate}
            labelFor={(point) => `${point.pass_rate}% of ${point.total} runs passed`}
            colorFor={(point) => (point.passed === point.total ? 'bg-emerald-500' : 'bg-red-500')}
          />
          <Bars
            title={`Average duration per ${trend.bucket}`}
            points={points}
            heightFor={(point) => (point.avg_duration_ms / slowest) * 100}
            labelFor={(point) => formatMs(point.avg_duration_ms)}
            colorFor={() => 'bg-sky-500'}
          />
        </div>
      )}
    </section>
  );
}
