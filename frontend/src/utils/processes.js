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

// ----- sorting -----

export const SORT_KEYS = ['cpu', 'memory', 'name', 'pid']

// Numbers are most useful biggest-first, names and PIDs smallest-first.
export const DEFAULT_DIRECTION = {
  cpu: 'desc',
  memory: 'desc',
  name: 'asc',
  pid: 'asc',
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

    // Stable order for ties, whatever the direction
    return (a.pid ?? 0) - (b.pid ?? 0)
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
