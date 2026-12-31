import api from '../services/api';
import { METRICS, METRIC_NAMES } from '../config/metricNames';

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


export {
  PAGE_SIZE,
  METRIC_FILTER_OPTIONS,
  EMPTY_FILTERS,
  EMPTY_LIST,
  filterParams,
  loadAnomalies,
  STATUS_OPTIONS,
  MUTE_OPTIONS,
  SEVERITY_STYLES,
  STATUS_STYLES,
  DETECTION_STATE,
  SEASONALITY_LABELS,
  SOURCE_STYLES,
  resolveSeverity,
  resolveDirection,
  metricLabel,
  formatDuration,
  scopeText,
};
