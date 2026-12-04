// Pure helpers for the Processes page: how a process state looks, how the
// table is sorted, and when a snapshot counts as stale.

// The OS-reported state of a process (see PROCESS_STATES in the backend).
// Colour tells the states apart; the label is always shown too.
export const STATE_META = {
  running: { label: 'Running', badge: 'bg-emerald-400/10 text-emerald-400' },
  sleeping: { label: 'Sleeping', badge: 'bg-sky-400/10 text-sky-400' },
  idle: { label: 'Idle', badge: 'bg-slate-400/10 text-slate-300' },
  blocked: { label: 'Blocked', badge: 'bg-amber-400/10 text-amber-400' },
  stopped: { label: 'Stopped', badge: 'bg-orange-400/10 text-orange-400' },
  zombie: { label: 'Zombie', badge: 'bg-red-400/10 text-red-400' },
  other: { label: 'Other', badge: 'bg-purple-400/10 text-purple-400' },
  unknown: { label: 'Unknown', badge: 'bg-gray-500/10 text-gray-400' },
}

export const STATE_ORDER = Object.keys(STATE_META)

export function getProcessState(process) {
  return STATE_META[process?.status] ? process.status : 'unknown'
}

// A PID is reused after a process exits. Two records describe different
// processes when both have a start time and the times are not close.
export function isSameInstance(first, second) {
  if (!first?.started_at || !second?.started_at) return true

  return Math.abs(new Date(first.started_at) - new Date(second.started_at)) <= 2000
}

export function getProcessKey(process) {
  return `${process.pid}:${process.started_at ?? ''}`
}

// ----- sorting -----

// `pid` applies to the process list, `count` to the grouped list
export const SORT_KEYS = ['cpu', 'memory', 'name', 'pid', 'count']

// Numbers are most useful biggest-first, names and PIDs smallest-first.
export const DEFAULT_DIRECTION = {
  cpu: 'desc',
  memory: 'desc',
  name: 'asc',
  pid: 'asc',
  count: 'desc',
}

export const DEFAULT_SORT = { key: 'cpu', direction: DEFAULT_DIRECTION.cpu }

export function sortProcesses(list, key, direction) {
  const sortKey = SORT_KEYS.includes(key) ? key : DEFAULT_SORT.key
  const factor = direction === 'asc' ? 1 : -1

  return [...list].sort((a, b) => {
    const diff =
      sortKey === 'name'
        ? String(a.name ?? '').localeCompare(String(b.name ?? ''), undefined, {
            sensitivity: 'base',
          })
        : (Number(a[sortKey]) || 0) - (Number(b[sortKey]) || 0)

    if (diff !== 0) return diff * factor

    // Stable order for ties, whatever the direction (groups have no PID)
    return (
      (a.pid ?? 0) - (b.pid ?? 0) ||
      String(a.name ?? '').localeCompare(String(b.name ?? ''))
    )
  })
}

// Clicking the active column reverses it; any other column starts in its
// natural direction.
export function nextSort(current, clickedKey) {
  if (current.key === clickedKey) {
    return {
      key: clickedKey,
      direction: current.direction === 'asc' ? 'desc' : 'asc',
    }
  }

  return {
    key: clickedKey,
    direction: DEFAULT_DIRECTION[clickedKey] ?? 'desc',
  }
}

// Value for the `aria-sort` attribute of a column header
export function ariaSortFor(sort, key) {
  if (sort.key !== key) return 'none'

  return sort.direction === 'asc' ? 'ascending' : 'descending'
}

// ----- staleness -----

// Used when the agent does not say how often it reports (older agents).
export const DEFAULT_REPORT_INTERVAL_MS = 30000

// A list is stale once about three reporting intervals have passed without a
// new one, which tolerates a missed report or two.
export const STALE_INTERVAL_MULTIPLIER = 3

export function getReportIntervalMs(intervalMs) {
  const interval = Number(intervalMs)

  return Number.isFinite(interval) && interval > 0
    ? interval
    : DEFAULT_REPORT_INTERVAL_MS
}

export function getStaleAfterMs(intervalMs) {
  return getReportIntervalMs(intervalMs) * STALE_INTERVAL_MULTIPLIER
}

export function isSnapshotStale(collectedAt, intervalMs, now = Date.now()) {
  if (!collectedAt) return false

  const time = new Date(collectedAt).getTime()

  if (Number.isNaN(time)) return false

  return now - time > getStaleAfterMs(intervalMs)
}

// "30 seconds", "90 seconds", "3 minutes"
export function formatDuration(ms) {
  const seconds = Math.max(1, Math.round(ms / 1000))

  if (seconds < 120) return `${seconds} seconds`

  return `${Math.round(seconds / 60)} minutes`
}

// ----- refreshing -----

// With live updates connected, polling is only a safety net.
export const LIVE_FALLBACK_POLL_MS = 60000

// Without them, poll as often as the agent reports: faster only repeats data.
export function getPollIntervalMs(intervalMs, live) {
  const interval = getReportIntervalMs(intervalMs)

  return live ? Math.max(interval, LIVE_FALLBACK_POLL_MS) : Math.max(interval, 5000)
}

// ----- saved view (filter, sort, grouping) -----

export const VIEW_STORAGE_KEY = 'pulseiq.processes.view'

export const DEFAULT_VIEW = { sort: DEFAULT_SORT, status: 'all', grouped: false }

// Storage can be unavailable or hold anything, so every value is checked.
export function loadView() {
  try {
    const saved = JSON.parse(window.localStorage.getItem(VIEW_STORAGE_KEY))
    const sortValid =
      SORT_KEYS.includes(saved?.sort?.key) &&
      ['asc', 'desc'].includes(saved?.sort?.direction)

    return {
      sort: sortValid
        ? { key: saved.sort.key, direction: saved.sort.direction }
        : DEFAULT_SORT,
      status: saved?.status === 'all' || STATE_ORDER.includes(saved?.status)
        ? saved.status
        : 'all',
      grouped: saved?.grouped === true,
    }
  } catch {
    return DEFAULT_VIEW
  }
}

export function saveView(view) {
  try {
    window.localStorage.setItem(VIEW_STORAGE_KEY, JSON.stringify(view))
  } catch {
    // the choice is simply not remembered
  }
}

// ----- history chart -----

// A gap is a stretch with no recorded data: the time between two points is more
// than this many times the usual step between them.
export const GAP_FACTOR = 2.5
export const DEFAULT_SAMPLE_STEP_S = 30
const HOURLY_STEP_S = 3600

function medianStep(times) {
  const deltas = []

  for (let i = 1; i < times.length; i += 1) {
    const delta = (times[i] - times[i - 1]) / 1000

    if (delta > 0) deltas.push(delta)
  }

  if (deltas.length === 0) return DEFAULT_SAMPLE_STEP_S

  deltas.sort((a, b) => a - b)

  return deltas[Math.floor(deltas.length / 2)]
}

// Turns history samples into points placed by time and into unbroken runs.
// A new run starts wherever data is missing, so the chart can leave that
// stretch empty instead of joining the two sides with a straight line.
//
// `bucketSeconds` is the history response's `bucket_seconds` (0 = raw samples).
// Hourly rollup points (7-day view) are one hour apart; the rest are
// `bucketSeconds` apart, or as far apart as the agent reports when raw.
export function buildHistorySeries(samples, field, bucketSeconds = 0) {
  const points = (Array.isArray(samples) ? samples : [])
    .map((sample) => {
      const time = new Date(sample.timestamp).getTime()
      const value = Number(sample[field])

      return {
        sample,
        time,
        value: Number.isFinite(value) ? value : 0,
        hourly: sample.source === 'hourly',
      }
    })
    .filter((point) => Number.isFinite(point.time))
    .sort((a, b) => a.time - b.time)

  if (points.length === 0) return { points, segments: [], start: 0, end: 0 }

  const rawStep =
    bucketSeconds > 0
      ? bucketSeconds
      : medianStep(points.filter((point) => !point.hourly).map((point) => point.time))
  const stepOf = (point) => (point.hourly ? HOURLY_STEP_S : rawStep)

  const segments = [[points[0]]]

  for (let i = 1; i < points.length; i += 1) {
    const previous = points[i - 1]
    const point = points[i]
    const step = Math.max(stepOf(previous), stepOf(point))

    if ((point.time - previous.time) / 1000 > step * GAP_FACTOR) {
      segments.push([point])
    } else {
      segments[segments.length - 1].push(point)
    }
  }

  return {
    points,
    segments,
    start: points[0].time,
    end: points[points.length - 1].time,
  }
}
