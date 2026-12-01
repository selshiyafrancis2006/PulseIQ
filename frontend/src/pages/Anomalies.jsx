import { useEffect, useRef, useState } from 'react'
import api from '../services/api'
import useHosts from '../hooks/useHosts'
import HostSelector from '../components/shared/hostSelector'

// Used only when a row has no persisted severity (older rows). The backend
// stores the real severity, which follows ANOMALY_CRITICAL_Z_THRESHOLD (5).
const FALLBACK_CRITICAL_SCORE = 5

const STATUS_OPTIONS = [
  { value: 'open', label: 'Open' },
  { value: 'acknowledged', label: 'Acknowledged' },
  { value: 'expected', label: 'Expected' },
  { value: 'not_anomaly', label: 'Not an anomaly' }
]

const MUTE_OPTIONS = [
  { minutes: 60, label: '1 hour' },
  { minutes: 480, label: '8 hours' },
  { minutes: 1440, label: '24 hours' },
  { minutes: 10080, label: '7 days' }
]

const SEVERITY_STYLES = {
  critical: {
    text: 'text-red-400',
    badge: 'border-red-500/40 bg-red-500/10 text-red-300'
  },
  warning: {
    text: 'text-yellow-400',
    badge: 'border-yellow-500/40 bg-yellow-500/10 text-yellow-300'
  }
}

const STATUS_STYLES = {
  open: 'border-gray-600 text-gray-200',
  acknowledged: 'border-blue-500/50 text-blue-300',
  expected: 'border-emerald-500/50 text-emerald-300',
  not_anomaly: 'border-gray-700 text-gray-500'
}

const DETECTION_STATE = {
  active: { label: 'active', style: 'border-emerald-500/40 text-emerald-300' },
  warming_up: { label: 'warming up', style: 'border-yellow-500/40 text-yellow-300' },
  collecting: { label: 'collecting data', style: 'border-gray-700 text-gray-400' }
}

const SEASONALITY_LABELS = {
  overall: 'overall baseline',
  hour_of_day: 'hour-of-day baseline',
  hour_of_week: 'hour-of-week baseline'
}

const SOURCE_STYLES = {
  fast: {
    label: 'Fast',
    title: 'Detected by the 5-minute fast path',
    style: 'border-purple-500/40 text-purple-300'
  },
  hourly: {
    label: 'Hourly',
    title: 'Detected from the hourly rollup',
    style: 'border-gray-600 text-gray-300'
  }
}

function resolveSeverity(anomaly) {
  if (anomaly.severity === 'critical' || anomaly.severity === 'warning') {
    return anomaly.severity
  }

  return Math.abs(Number(anomaly.deviation_score)) >= FALLBACK_CRITICAL_SCORE
    ? 'critical'
    : 'warning'
}

function resolveDirection(anomaly) {
  if (anomaly.direction === 'spike' || anomaly.direction === 'drop') {
    return anomaly.direction
  }

  return Number(anomaly.value) >= Number(anomaly.baseline_mean) ? 'spike' : 'drop'
}

function metricLabel(anomaly) {
  return anomaly.metric_label || anomaly.metric_name.replace(/_/g, ' ')
}

function formatDuration(startValue, endValue) {
  const start = new Date(startValue).getTime()
  const end = new Date(endValue).getTime()

  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return null
  }

  const totalMinutes = Math.round((end - start) / 60000)

  if (totalMinutes < 1) return '<1m'

  const days = Math.floor(totalMinutes / 1440)
  const hours = Math.floor((totalMinutes % 1440) / 60)
  const minutes = totalMinutes % 60

  const parts = []
  if (days) parts.push(`${days}d`)
  if (hours) parts.push(`${hours}h`)
  if (minutes && !days) parts.push(`${minutes}m`)

  return parts.join(' ')
}

function scopeText(anomaly) {
  return [
    anomaly.service_name ? `service ${anomaly.service_name}` : null,
    anomaly.route ? `route ${anomaly.route}` : null
  ].filter(Boolean).join(' · ')
}

export default function Anomalies() {

  const {
    hosts,
    selectedHostId,
    setSelectedHostId,
    loading: hostsLoading,
    error: hostsError
  } = useHosts()

  const [anomalies, setAnomalies] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [retryCount, setRetryCount] = useState(0)
  const [detection, setDetection] = useState(null)
  const [savingIds, setSavingIds] = useState([])
  const [notice, setNotice] = useState('')
  const [actionError, setActionError] = useState('')

  // Lets an action that finishes late tell whether the person has since
  // switched to another host.
  const currentHostRef = useRef(selectedHostId)

  useEffect(() => {
    currentHostRef.current = selectedHostId
  }, [selectedHostId])

  useEffect(() => {

    // No host selected (no hosts yet, or the hosts are still loading): there is
    // nothing to fetch, so make sure nothing from a previous host is left behind.
    if (!selectedHostId) {
      setAnomalies([])
      setDetection(null)
      setError('')
      setNotice('')
      setActionError('')
      setSavingIds([])
      setLoading(false)
      return undefined
    }

    // A different host: drop the previous host's rows right away instead of
    // showing them under the new host's name until the response arrives.
    let cancelled = false

    setAnomalies([])
    setDetection(null)
    setError('')
    setNotice('')
    setActionError('')
    setSavingIds([])
    setLoading(true)

    const fetchAnomalies = async () => {

      try {

        const { data } = await api.get('/anomalies', {
          params: { host_id: selectedHostId }
        })

        if (cancelled) return

        setAnomalies(Array.isArray(data) ? data : [])
        setError('')

      } catch (err) {

        if (cancelled) return

        console.error('Failed to fetch anomalies:', err)
        setError(
          err.response?.data?.error ||
          'Unable to load anomalies. Check your connection and try again.'
        )

      } finally {

        if (!cancelled) {
          setLoading(false)
        }

      }

    }

    // Detection state is secondary: if it cannot be loaded the anomaly list
    // still works, so a failure here is not shown as an error.
    const fetchDetection = async () => {

      try {

        const { data } = await api.get('/anomalies/status', {
          params: { host_id: selectedHostId }
        })

        if (cancelled) return

        if (data && Array.isArray(data.metrics)) {
          setDetection(data)
        }

      } catch {
        // keep whatever was shown last
      }

    }

    const refresh = () => {
      fetchAnomalies()
      fetchDetection()
    }

    refresh()

    const interval = setInterval(refresh, 10000)

    return () => {
      cancelled = true
      clearInterval(interval)
    }

  }, [selectedHostId, retryCount])

  const setSaving = (id, saving) => {
    setSavingIds((ids) => (
      saving ? [...ids, id] : ids.filter((value) => value !== id)
    ))
  }

  const changeStatus = async (anomaly, status) => {

    if (status === anomaly.status) return

    const hostId = selectedHostId

    setActionError('')
    setNotice('')
    setSaving(anomaly.id, true)

    try {

      const { data } = await api.patch(`/anomalies/${anomaly.id}/status`, { status })

      if (currentHostRef.current !== hostId) return

      setAnomalies((rows) => rows.map((row) => (
        row.id === anomaly.id
          ? {
              ...row,
              status: data?.status || status,
              status_updated_at: data?.status_updated_at || row.status_updated_at
            }
          : row
      )))

    } catch (err) {

      if (currentHostRef.current !== hostId) return

      console.error('Failed to update anomaly status:', err)
      setActionError(
        err.response?.data?.error || 'Could not update the anomaly status. Try again.'
      )

    } finally {

      if (currentHostRef.current === hostId) {
        setSaving(anomaly.id, false)
      }

    }

  }

  const muteSeries = async (anomaly, minutes) => {

    const hostId = selectedHostId
    const option = MUTE_OPTIONS.find((item) => item.minutes === minutes)

    if (!option) return

    setActionError('')
    setNotice('')
    setSaving(anomaly.id, true)

    try {

      const { data } = await api.post('/anomalies/mute', {
        host_id: hostId,
        metric_name: anomaly.metric_name,
        service_name: anomaly.service_name || undefined,
        route: anomaly.route || undefined,
        duration_minutes: minutes
      })

      if (currentHostRef.current !== hostId) return

      const until = data?.muted_until
        ? ` until ${new Date(data.muted_until).toLocaleString()}`
        : ` for ${option.label}`
      const scope = scopeText(anomaly)

      setNotice(
        `Muted ${metricLabel(anomaly)}${scope ? ` (${scope})` : ''}${until}.`
      )

    } catch (err) {

      if (currentHostRef.current !== hostId) return

      console.error('Failed to mute anomaly series:', err)
      setActionError(
        err.response?.data?.error || 'Could not mute this series. Try again.'
      )

    } finally {

      if (currentHostRef.current === hostId) {
        setSaving(anomaly.id, false)
      }

    }

  }

  const noHosts = !hostsLoading && hosts.length === 0
  const warmupHours = detection?.warmup_samples ?? 24

  const renderDetection = () => {

    if (!detection) return null

    const fastPath = detection.fast_path

    return (
      <div className="
        bg-[#1a1a1a]
        border border-[#2a2a2a]
        rounded-xl
        px-5 py-4
        space-y-3
      ">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xs uppercase tracking-widest text-gray-500">
            Detection status
          </h2>
          {fastPath && (
            <p className="text-xs text-gray-400">
              Fast path: {fastPath.enabled
                ? `on (${fastPath.consecutive_buckets} consecutive 5-minute buckets)`
                : 'off'}
            </p>
          )}
        </div>

        <ul className="flex flex-wrap gap-2">
          {detection.metrics.map((metric) => {
            const state = DETECTION_STATE[metric.state] || DETECTION_STATE.collecting
            const detail = [
              `${metric.samples} hourly sample${metric.samples === 1 ? '' : 's'}`,
              metric.seasonality ? SEASONALITY_LABELS[metric.seasonality] : null
            ].filter(Boolean).join(' · ')

            return (
              <li
                key={metric.metric_name}
                title={detail}
                className={`rounded-full border px-3 py-1 text-xs ${state.style}`}
              >
                {metric.metric_name.replace(/_/g, ' ')}: {state.label}
              </li>
            )
          })}
        </ul>
      </div>
    )

  }

  const renderRow = (a) => {

    const severity = resolveSeverity(a)
    const severityStyle = SEVERITY_STYLES[severity]
    const direction = resolveDirection(a)
    const source = SOURCE_STYLES[a.source]
    const status = STATUS_OPTIONS.some((option) => option.value === a.status)
      ? a.status
      : 'open'
    const saving = savingIds.includes(a.id)
    const scope = scopeText(a)
    const startedAt = a.bucket_start || a.timestamp
    const duration = a.ended_at ? formatDuration(startedAt, a.ended_at) : null
    const label = metricLabel(a)
    const unit = a.unit || ''

    return (
      <tr
        key={a.id}
        className={`border-b border-[#2a2a2a] last:border-0 ${
          status === 'not_anomaly' ? 'opacity-60' : ''
        }`}
      >
        <td className="px-5 py-4 text-gray-400 whitespace-nowrap">
          <div>{new Date(startedAt).toLocaleString()}</div>
          {duration && (
            <div className="mt-1 text-xs text-gray-500">Lasted {duration}</div>
          )}
        </td>
        <td className="px-5 py-4 font-medium">
          <div>{label}</div>
          {scope && (
            <div
              title={scope}
              className="mt-1 max-w-xs truncate text-xs font-normal text-gray-500"
            >
              {scope}
            </div>
          )}
        </td>
        <td className="px-5 py-4">
          <span
            className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${severityStyle.badge}`}
          >
            {severity === 'critical' ? 'Critical' : 'Warning'}
          </span>
        </td>
        <td className="px-5 py-4">
          {parseFloat(a.value).toFixed(1)}
          {unit && <span className="ml-1 text-xs text-gray-500">{unit}</span>}
        </td>
        <td className="px-5 py-4 text-gray-400">
          {parseFloat(a.baseline_mean).toFixed(1)} ± {parseFloat(a.baseline_stddev).toFixed(1)}
        </td>
        <td className={`px-5 py-4 font-semibold ${severityStyle.text}`}>
          <span
            role="img"
            aria-label={direction === 'spike' ? 'above baseline' : 'below baseline'}
            className="mr-1"
          >
            {direction === 'spike' ? '▲' : '▼'}
          </span>
          {parseFloat(a.deviation_score).toFixed(1)}σ
        </td>
        <td className="px-5 py-4">
          {source ? (
            <span
              title={source.title}
              className={`rounded-full border px-2.5 py-0.5 text-xs ${source.style}`}
            >
              {source.label}
            </span>
          ) : (
            <span className="text-gray-600">—</span>
          )}
        </td>
        <td className="px-5 py-4">
          <select
            aria-label={`Status of ${label} anomaly ${a.id}`}
            value={status}
            disabled={saving}
            onChange={(e) => changeStatus(a, e.target.value)}
            className={`rounded-md border bg-gray-800 px-2 py-1 text-xs ${STATUS_STYLES[status]}`}
          >
            {STATUS_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </td>
        <td className="px-5 py-4">
          <select
            aria-label={`Mute ${label} for anomaly ${a.id}`}
            value=""
            disabled={saving}
            onChange={(e) => muteSeries(a, Number(e.target.value))}
            className="rounded-md border border-gray-700 bg-gray-800 px-2 py-1 text-xs text-gray-300"
          >
            <option value="" disabled>Mute…</option>
            {MUTE_OPTIONS.map((option) => (
              <option key={option.minutes} value={option.minutes}>
                Mute {option.label}
              </option>
            ))}
          </select>
        </td>
      </tr>
    )

  }

  const renderBody = () => {

    if (hostsLoading) {
      return <p className="p-5 text-sm text-gray-500">Loading...</p>
    }

    if (noHosts) {
      return hostsError ? (
        <p role="alert" className="p-5 text-sm text-red-400">{hostsError}</p>
      ) : (
        <p className="p-5 text-sm text-gray-500">
          No hosts yet. Add a host to start collecting metrics; anomaly detection
          begins once it has enough hourly history.
        </p>
      )
    }

    if (loading) {
      return <p className="p-5 text-sm text-gray-500">Loading...</p>
    }

    if (error && anomalies.length === 0) {
      return (
        <div role="alert" className="p-5 text-sm">
          <p className="text-red-400">{error}</p>
          <button
            type="button"
            onClick={() => setRetryCount((count) => count + 1)}
            className="mt-3 rounded-md border border-gray-700 px-3 py-1.5 text-gray-300 hover:bg-gray-800"
          >
            Retry
          </button>
        </div>
      )
    }

    if (anomalies.length === 0) {
      return (
        <p className="p-5 text-sm text-gray-500">
          No anomalies detected for this host. Baselines require at least
          {' '}{warmupHours} hours of history before detection becomes active.
        </p>
      )
    }

    return (
      <>
        {error && (
          <p role="alert" className="px-5 py-3 text-sm text-red-400 border-b border-[#2a2a2a]">
            Could not refresh anomalies: {error}
          </p>
        )}
        {actionError && (
          <p role="alert" className="px-5 py-3 text-sm text-red-400 border-b border-[#2a2a2a]">
            {actionError}
          </p>
        )}
        {notice && (
          <p role="status" className="px-5 py-3 text-sm text-emerald-300 border-b border-[#2a2a2a]">
            {notice}
          </p>
        )}
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[#2a2a2a] text-left text-gray-500 uppercase text-xs tracking-widest">
                <th className="px-5 py-3">Time</th>
                <th className="px-5 py-3">Metric</th>
                <th className="px-5 py-3">Severity</th>
                <th className="px-5 py-3">Value</th>
                <th className="px-5 py-3">Baseline (typical ± spread)</th>
                <th className="px-5 py-3">Deviation</th>
                <th className="px-5 py-3">Source</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3">Notifications</th>
              </tr>
            </thead>
            <tbody>
              {anomalies.map(renderRow)}
            </tbody>
          </table>
        </div>
      </>
    )
  }

  return (
    <div className="space-y-8 text-white">

      {/* HEADER */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold">Anomalies</h1>
          <p className="mt-2 text-gray-400">
            Metric values that deviate significantly from this host's own historical baseline.
          </p>
        </div>

        <HostSelector
          hosts={hosts}
          selectedHostId={selectedHostId}
          onChange={setSelectedHostId}
        />
      </div>

      {/* DETECTION STATUS */}
      {!hostsLoading && !noHosts && renderDetection()}

      {/* ANOMALIES LIST */}
      <div className="
        bg-[#1a1a1a]
        border border-[#2a2a2a]
        rounded-xl
        overflow-hidden
      ">

        {renderBody()}

      </div>

    </div>
  )
}
