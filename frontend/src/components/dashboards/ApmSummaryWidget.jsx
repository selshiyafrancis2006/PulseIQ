import usePolledResource from '../../hooks/usePolledResource'
import { apiFetch } from '../../utils/apiFetch'
import { API_BASE_URL } from '../../config/api'
import { formatMs, formatPercent, toChartNumber } from '../../utils/apm'

const POLL_INTERVAL_MS = 15000

const RANGE_LABELS = {
  '15m': 'Last 15 minutes',
  '1h': 'Last hour',
  '6h': 'Last 6 hours',
  '24h': 'Last 24 hours',
  '7d': 'Last 7 days'
}

async function getJson(path, params, signal) {
  const response = await apiFetch(`${API_BASE_URL}${path}?${params}`, { signal })

  if (!response.ok) {
    let message = `Request failed (${response.status})`

    try {
      const body = await response.json()
      if (body?.error) message = body.error
    } catch {
      // Keep the status-based message.
    }

    throw new Error(message)
  }

  return response.json()
}

// Headline numbers and the p95 trend for a host (optionally one service).
async function fetchSnapshot(hostId, range, service, signal) {
  const params = new URLSearchParams({
    host_id: String(hostId),
    range
  })

  if (service) {
    params.set('service', service)
  }

  const [overview, series] = await Promise.all([
    getJson('/api/apm/traces/overview', params, signal),
    getJson('/api/apm/traces/timeseries', params, signal)
  ])

  if (!overview || typeof overview !== 'object' || !Array.isArray(series?.points)) {
    throw new Error('Unexpected response from APM endpoints')
  }

  return { overview, points: series.points }
}

// Splits the series into runs of consecutive values so a bucket with no
// traffic shows as a gap instead of a line joining the points either side.
function sparklineSegments(values, width, height) {
  const numbers = values.filter((value) => value !== null)

  if (numbers.length < 2) {
    return []
  }

  const max = Math.max(...numbers)
  const min = Math.min(...numbers)
  const span = max - min || 1
  const step = values.length > 1 ? width / (values.length - 1) : width
  const pad = 2

  const segments = []
  let current = []

  values.forEach((value, index) => {
    if (value === null) {
      if (current.length > 0) segments.push(current)
      current = []
      return
    }

    const x = index * step
    const y = pad + (height - pad * 2) * (1 - (value - min) / span)

    current.push(`${x.toFixed(1)},${y.toFixed(1)}`)
  })

  if (current.length > 0) segments.push(current)

  return segments
}

function P95Sparkline({ points }) {
  const values = points.map((point) => toChartNumber(point.p95_duration_ms))
  const segments = sparklineSegments(values, 100, 28)

  if (segments.length === 0) {
    return (
      <p className="text-center text-[10px] text-gray-600">Not enough data for a trend yet</p>
    )
  }

  return (
    <svg
      role="img"
      aria-label="p95 latency trend"
      viewBox="0 0 100 28"
      preserveAspectRatio="none"
      className="h-8 w-full text-amber-400"
    >
      {segments.map((segment, index) => (
        segment.length === 1 ? (
          <circle
            key={index}
            cx={segment[0].split(',')[0]}
            cy={segment[0].split(',')[1]}
            r="1.2"
            fill="currentColor"
          />
        ) : (
          <polyline
            key={index}
            points={segment.join(' ')}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        )
      ))}
    </svg>
  )
}

export default function ApmSummaryWidget({ hostId, service = '', timeRange = '1h' }) {
  const range = RANGE_LABELS[timeRange] ? timeRange : '1h'
  const serviceName = typeof service === 'string' ? service : ''

  const { data: snapshot, loading, error } = usePolledResource(
    (signal) => fetchSnapshot(hostId, range, serviceName, signal),
    {
      key: `${hostId}:${range}:${serviceName}`,
      enabled: Boolean(hostId),
      intervalMs: POLL_INTERVAL_MS
    }
  )

  if (!hostId) {
    return (
      <div className="h-full flex items-center justify-center text-xs text-gray-600">
        No host selected
      </div>
    )
  }

  if (loading) {
    return (
      <div className="h-full flex items-center justify-center gap-4 p-4">
        <div className="h-10 w-14 bg-[#2a2a2a] rounded animate-pulse" />
        <div className="h-10 w-14 bg-[#2a2a2a] rounded animate-pulse" />
        <div className="h-10 w-14 bg-[#2a2a2a] rounded animate-pulse" />
      </div>
    )
  }

  if (!snapshot) {
    return (
      <div className="h-full flex items-center justify-center p-4 text-center text-xs text-red-400">
        {error ? `Couldn't load APM data: ${error}` : 'No data yet'}
      </div>
    )
  }

  const { overview, points } = snapshot
  const hasErrors = Number(overview.error_count) > 0

  return (
    <div className="h-full flex flex-col justify-center gap-3 p-4">
      <div className="flex items-center justify-around text-center">
        <div>
          <p className="text-2xl font-bold text-amber-400">{formatMs(overview.p95_duration_ms)}</p>
          <p className="text-xs text-gray-500 mt-1">p95</p>
        </div>

        <div>
          <p className={`text-2xl font-bold ${hasErrors ? 'text-red-400' : 'text-white'}`}>
            {formatPercent(overview.error_rate)}
          </p>
          <p className="text-xs text-gray-500 mt-1">Error rate</p>
        </div>

        <div>
          <p className="text-2xl font-bold text-white">
            {Number(overview.request_count || 0).toLocaleString()}
          </p>
          <p className="text-xs text-gray-500 mt-1">Requests</p>
        </div>
      </div>

      <P95Sparkline points={points} />

      <p className="text-center text-[10px] text-gray-600">
        {serviceName ? `${serviceName} · ` : ''}
        {RANGE_LABELS[range]}
        {error && <span className="text-yellow-500"> · update failed, showing last data</span>}
      </p>
    </div>
  )
}
