import { signedIn } from '../utils/session'
import { useEffect, useRef, useState } from 'react'
import api from '../services/api'
import useHosts from '../hooks/useHosts'
import HostSelector from '../components/shared/hostSelector'
import { METRICS, METRIC_NAMES } from '../config/metricNames'
import { formatDateTime } from "../utils/dateTime";
import WriteOnly from '../components/WriteOnly'

const PAGE_SIZE = 50
// Largest page the API accepts.
const MAX_PAGE_SIZE = 200

const METRIC_FILTER_OPTIONS = [
  ...METRIC_NAMES.map((name) => ({ value: name, label: METRICS[name].name })),
  { value: 'apm_p95_ms', label: 'Route p95 latency' },
  { value: 'apm_error_rate', label: 'Route error rate' },
  { value: 'apm_throughput_drop', label: 'Route throughput drop' }
]

const EMPTY_FILTERS = { metric_name: '', severity: '', status: '', from: '', to: '' }

const EMPTY_LIST = { key: null, rows: [], visible: 0, hasMore: false }

// The date inputs give a day (YYYY-MM-DD) in the viewer's time zone, so send
// the start of the first day and the end of the last one.
function filterParams(filters) {
  const params = {}

  for (const name of ['metric_name', 'severity', 'status']) {
    if (filters[name]) params[name] = filters[name]
  }

  for (const [name, time] of [['from', '00:00:00.000'], ['to', '23:59:59.999']]) {
    const date = filters[name] ? new Date(`${filters[name]}T${time}`) : null
    if (date && !Number.isNaN(date.getTime())) params[name] = date.toISOString()
  }

  return params
}

// Loads the newest `visible` anomalies, in as many requests as that needs.
async function loadAnomalies(params, visible) {
  if (visible <= PAGE_SIZE) {
    const { data } = await api.get('/anomalies', { params })
    const rows = Array.isArray(data) ? data : []
    return { rows, hasMore: rows.length === PAGE_SIZE }
  }

  const byId = new Map()
  let offset = 0
  let hasMore = true

  while (hasMore && offset < visible) {
    const limit = Math.min(MAX_PAGE_SIZE, visible - offset)
    const { data } = await api.get('/anomalies', { params: { ...params, limit, offset } })
    const rows = Array.isArray(data) ? data : []

    // A new anomaly between two requests shifts the offsets by one.
    rows.forEach((row) => byId.set(row.id, row))
    hasMore = rows.length === limit
    offset += limit
  }

  return { rows: [...byId.values()], hasMore }
}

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

  const [list, setList] = useState(EMPTY_LIST)
  const [error, setError] = useState('')
  const [filters, setFilters] = useState(EMPTY_FILTERS)
  const [paging, setPaging] = useState({ key: null, visible: PAGE_SIZE })
  const [mutes, setMutes] = useState(null)
  const [mutesError, setMutesError] = useState('')
  const [mutesVersion, setMutesVersion] = useState(0)
  const [cancellingIds, setCancellingIds] = useState([])
  const [retryCount, setRetryCount] = useState(0)
  const [detection, setDetection] = useState(null)
  const [savingIds, setSavingIds] = useState([])
  const [notice, setNotice] = useState('')
  const [actionError, setActionError] = useState('')

  // Rows belong to one host and one set of filters. Rows loaded for another
  // combination are never shown.
  const filterKey = JSON.stringify(filterParams(filters))
  const listKey = `${selectedHostId}|${filterKey}`
  const visible = paging.key === listKey ? paging.visible : PAGE_SIZE
  const isCurrent = Boolean(selectedHostId) && list.key === listKey
  const anomalies = isCurrent ? list.rows : []
  const loading = Boolean(selectedHostId) && !isCurrent
  const loadingMore = isCurrent && list.visible < visible && !error
  const filtered = filterKey !== '{}'

  const setAnomalies = (update) => {
    setList((current) => ({ ...current, rows: update(current.rows) }))
  }

  // Lets an action that finishes late tell whether the person has since
  // switched to another host.
  const currentHostRef = useRef(selectedHostId)

  useEffect(() => {
    currentHostRef.current = selectedHostId
  }, [selectedHostId])

  useEffect(() => {

    // A different host (or none): drop everything that belonged to the
    // previous one.
    setList(EMPTY_LIST)
    setDetection(null)
    setMutes(null)
    setMutesError('')
    setError('')
    setNotice('')
    setActionError('')
    setSavingIds([])
    setCancellingIds([])

    if (!selectedHostId) return undefined

    let cancelled = false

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

    fetchDetection()

    const interval = setInterval(fetchDetection, 10000)

    return () => {
      cancelled = true
      clearInterval(interval)
    }

  }, [selectedHostId])

  useEffect(() => {

    if (!selectedHostId) return undefined

    let cancelled = false

    setError('')

    const params = { host_id: selectedHostId, ...JSON.parse(filterKey) }

    const fetchAnomalies = async () => {

      try {

        const { rows, hasMore } = await loadAnomalies(params, visible)

        if (cancelled) return

        setList({ key: listKey, rows, visible, hasMore })
        setError('')

      } catch (err) {

        if (cancelled) return

        console.error('Failed to fetch anomalies:', err)
        setError(
          err.response?.data?.error ||
          'Unable to load anomalies. Check your connection and try again.'
        )
        // Keep rows already shown for this list; otherwise show the error alone.
        setList((current) => (
          current.key === listKey
            ? current
            : { key: listKey, rows: [], visible, hasMore: false }
        ))

      }

    }

    fetchAnomalies()

    const interval = setInterval(fetchAnomalies, 10000)

    return () => {
      cancelled = true
      clearInterval(interval)
    }

  }, [selectedHostId, filterKey, listKey, visible, retryCount])

  useEffect(() => {

    if (!selectedHostId) return undefined

    let cancelled = false

    const fetchMutes = async () => {

      try {

        const { data } = await api.get('/anomalies/mutes', {
          params: { host_id: selectedHostId }
        })

        if (cancelled) return

        setMutes(Array.isArray(data) ? data : [])
        setMutesError('')

      } catch (err) {

        if (cancelled) return

        console.error('Failed to fetch anomaly mutes:', err)
        setMutesError('Could not load active mutes.')

      }

    }

    fetchMutes()

    const interval = setInterval(fetchMutes, 10000)

    return () => {
      cancelled = true
      clearInterval(interval)
    }

  }, [selectedHostId, mutesVersion])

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
        ? ` until ${formatDateTime(data.muted_until)}`
        : ` for ${option.label}`
      const scope = scopeText(anomaly)

      setNotice(
        `Muted ${metricLabel(anomaly)}${scope ? ` (${scope})` : ''}${until}.`
      )
      setMutesVersion((version) => version + 1)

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

  const cancelMute = async (mute) => {

    const hostId = selectedHostId

    setActionError('')
    setNotice('')
    setCancellingIds((ids) => [...ids, mute.id])

    try {

      await api.delete(`/anomalies/mutes/${mute.id}`)

      if (currentHostRef.current !== hostId) return

      setMutes((rows) => (rows || []).filter((row) => row.id !== mute.id))
      setNotice('Mute cancelled.')
      setMutesVersion((version) => version + 1)

    } catch (err) {

      if (currentHostRef.current !== hostId) return

      console.error('Failed to cancel anomaly mute:', err)
      setActionError(
        err.response?.data?.error || 'Could not cancel the mute. Try again.'
      )

    } finally {

      if (currentHostRef.current === hostId) {
        setCancellingIds((ids) => ids.filter((id) => id !== mute.id))
      }

    }

  }

  const changeFilter = (name, value) => {
    setNotice('')
    setActionError('')
    setFilters((current) => ({ ...current, [name]: value }))
  }

  const loadMore = () => {
    const next = list.visible + PAGE_SIZE

    // Asking for the same page again means the last attempt failed.
    if (next === visible) {
      setRetryCount((count) => count + 1)
    } else {
      setPaging({ key: listKey, visible: next })
    }
  }

  const retry = () => {
    setList(EMPTY_LIST)
    setRetryCount((count) => count + 1)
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

  const renderFilters = () => {

    const inputClass =
      'mt-1 block rounded-md border border-gray-700 bg-gray-800 px-2 py-1.5 text-xs text-gray-200'

    const select = (name, label, anyLabel, options) => (
      <label className="text-xs text-gray-500">
        {label}
        <select
          aria-label={`Filter by ${label.toLowerCase()}`}
          value={filters[name]}
          onChange={(e) => changeFilter(name, e.target.value)}
          className={inputClass}
        >
          <option value="">{anyLabel}</option>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
    )

    const dateInput = (name, label) => (
      <label className="text-xs text-gray-500">
        {label}
        <input
          type="date"
          aria-label={label}
          value={filters[name]}
          min={name === 'to' ? filters.from || undefined : undefined}
          max={name === 'from' ? filters.to || undefined : undefined}
          onChange={(e) => changeFilter(name, e.target.value)}
          className={inputClass}
        />
      </label>
    )

    return (
      <div className="flex flex-wrap items-end gap-3">
        {select('metric_name', 'Metric', 'All metrics', METRIC_FILTER_OPTIONS)}
        {select('severity', 'Severity', 'Any severity', [
          { value: 'critical', label: 'Critical only' },
          { value: 'warning', label: 'Warning only' }
        ])}
        {select('status', 'Status', 'Any status', STATUS_OPTIONS)}
        {dateInput('from', 'Detected from')}
        {dateInput('to', 'Detected to')}
        {Object.values(filters).some(Boolean) && (
          <button
            type="button"
            onClick={() => setFilters(EMPTY_FILTERS)}
            className="rounded-md border border-gray-700 px-3 py-1.5 text-xs text-gray-300 hover:bg-gray-800"
          >
            Clear filters
          </button>
        )}
      </div>
    )

  }

  const renderMutes = () => {

    if (!mutesError && (!mutes || mutes.length === 0)) return null

    return (
      <section
        aria-label="Active mutes"
        className="bg-[#1a1a1a] border border-[#2a2a2a] rounded-xl px-5 py-4 space-y-3"
      >
        <h2 className="text-xs uppercase tracking-widest text-gray-500">
          Active mutes
        </h2>

        {mutesError && <p className="text-sm text-red-400">{mutesError}</p>}

        <ul className="space-y-2">
          {(mutes || []).map((mute) => {
            const label =
              METRIC_FILTER_OPTIONS.find((option) => option.value === mute.metric_name)?.label ||
              mute.metric_name.replace(/_/g, ' ')
            const scope = scopeText(mute)
            const name = `${label}${scope ? ` (${scope})` : ''}`

            return (
              <li
                key={mute.id}
                className="flex flex-wrap items-center justify-between gap-2 text-sm"
              >
                <span className="min-w-0 break-all text-gray-300">
                  {name}
                  <span className="ml-2 text-xs text-gray-500">
                    until {formatDateTime(mute.muted_until)}
                  </span>
                </span>
                <WriteOnly>
                  <button
                    type="button"
                    aria-label={`Cancel mute for ${name}`}
                    disabled={cancellingIds.includes(mute.id)}
                    onClick={() => cancelMute(mute)}
                    className="rounded-md border border-gray-700 px-3 py-1 text-xs text-gray-300 hover:bg-gray-800 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                </WriteOnly>
              </li>
            )
          })}
        </ul>
      </section>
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
          <div>{formatDateTime(startedAt)}</div>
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
            disabled={saving || signedIn().role === 'viewer'}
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
          <WriteOnly>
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
          </WriteOnly>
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
            onClick={retry}
            className="mt-3 rounded-md border border-gray-700 px-3 py-1.5 text-gray-300 hover:bg-gray-800"
          >
            Retry
          </button>
        </div>
      )
    }

    if (anomalies.length === 0 && filtered) {
      return (
        <p className="p-5 text-sm text-gray-500">
          No anomalies match these filters.
        </p>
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
        {list.hasMore && (
          <div className="border-t border-[#2a2a2a] px-5 py-3 text-center">
            <button
              type="button"
              onClick={loadMore}
              disabled={loadingMore}
              className="rounded-md border border-gray-700 px-3 py-1.5 text-sm text-gray-300 hover:bg-gray-800 disabled:opacity-50"
            >
              {loadingMore ? 'Loading more...' : 'Load more'}
            </button>
          </div>
        )}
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

      {!hostsLoading && !noHosts && renderMutes()}

      {!hostsLoading && !noHosts && renderFilters()}

      {/* Results of actions stay visible even when the list is empty. */}
      {actionError && (
        <p role="alert" className="text-sm text-red-400">{actionError}</p>
      )}
      {notice && (
        <p role="status" className="text-sm text-emerald-300">{notice}</p>
      )}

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
