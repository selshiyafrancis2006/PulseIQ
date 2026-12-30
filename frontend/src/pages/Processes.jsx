import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import useHosts from '../hooks/useHosts'
import LoadError from '../components/LoadError'
import useHostProcesses from '../hooks/useHostProcesses'
import HostSelector from '../components/shared/hostSelector'
import ProcessTable from '../components/processes/ProcessTable'
import ProcessActivityFeed from '../components/processes/ProcessActivityFeed'
import { getHostStatus } from '../utils/hostStatus'
import {
  DEFAULT_DIRECTION,
  STATE_META,
  STATE_ORDER,
  formatDuration,
  getPollIntervalMs,
  getProcessState,
  getReportIntervalMs,
  getStaleAfterMs,
  isSnapshotStale,
  loadView,
  nextSort,
  saveView,
  sortProcesses,
} from '../utils/processes'
import { formatTime } from "../utils/dateTime";

// How often the page re-checks whether the list has become stale (no requests)
const CLOCK_INTERVAL_MS = 10000

// Stable reference, so "no processes yet" doesn't change on every render
const NO_PROCESSES = []

const TREND_RANGES = [
  { value: '1h', label: 'Last hour' },
  { value: '6h', label: 'Last 6 hours' },
  { value: '24h', label: 'Last 24 hours' },
]

const SORT_OPTIONS = [
  { key: 'cpu', label: 'Sort by CPU' },
  { key: 'memory', label: 'Sort by Memory' },
  { key: 'name', label: 'Sort by Name' },
  { key: 'pid', label: 'Sort by PID' },
]

function pickMax(list, key) {
  return list.length
    ? list.reduce((max, item) => ((item[key] ?? 0) > (max[key] ?? 0) ? item : max))
    : null
}

function SummaryCard({ title, value, note, loading, testId }) {
  return (
    <div className="bg-[#1a1a1a] border border-[#2a2a2a] rounded-xl p-5">
      <p className="text-sm text-gray-400">{title}</p>

      {loading ? (
        <div
          data-testid="processes-skeleton"
          aria-hidden="true"
          className="mt-2 h-9 w-24 rounded bg-[#2a2a2a] animate-pulse"
        />
      ) : (
        <p data-testid={testId} className="text-3xl font-bold text-emerald-400 mt-2">
          {value}
        </p>
      )}

      <p className="text-xs text-gray-500 mt-1">{loading ? '\u00a0' : note}</p>
    </div>
  )
}

export default function Processes() {
  const { hosts, selectedHostId, setSelectedHostId, loading: hostsLoading, error: hostsError, refetch: refetchHosts } = useHosts()
  const [searchParams, setSearchParams] = useSearchParams()

  // A deep link (/processes?host=ID) wins over the default host
  const hostParam = searchParams.get('host')
  const linkedHost = hosts.find((host) => String(host.id) === hostParam)
  const activeHostId = linkedHost
    ? linkedHost.id
    : hostsLoading && hostParam
      ? null
      : selectedHostId

  const { data, error, loading: fetching, live } = useHostProcesses(activeHostId)

  const pidParam = searchParams.get('pid')
  const linkedPid =
    /^\d+$/.test(pidParam || '') && Number.isSafeInteger(Number(pidParam))
      ? Number(pidParam)
      : null
  const [search, setSearch] = useState(() =>
    linkedPid !== null ? String(linkedPid) : ''
  )
  const [trendRange, setTrendRange] = useState('1h')
  const [view, setView] = useState(loadView)
  const [, setClock] = useState(0)

  useEffect(() => {
    saveView(view)
  }, [view])

  useEffect(() => {
    const timer = setInterval(() => setClock((tick) => tick + 1), CLOCK_INTERVAL_MS)

    return () => clearInterval(timer)
  }, [])

  const changeHost = (id) => {
    setSelectedHostId(id)
    setSearchParams(
      (params) => {
        params.set('host', String(id))
        return params
      },
      { replace: true }
    )
  }

  const loading = hostsLoading || fetching
  const hasData = data !== null
  const visibleProcesses = Array.isArray(data?.processes) ? data.processes : NO_PROCESSES
  const groups = Array.isArray(data?.groups) ? data.groups : null
  const visibleCollectedAt = data?.collected_at ? new Date(data.collected_at) : null
  const hasSnapshot = visibleCollectedAt !== null
  const cpuCores = data?.cpu_cores ?? null

  // Older agents send no groups, so the saved choice is only applied when they exist
  const grouped = view.grouped && groups !== null
  const status = grouped ? 'all' : view.status
  const sortKey =
    grouped && view.sort.key === 'pid'
      ? 'count'
      : !grouped && view.sort.key === 'count'
        ? 'pid'
        : view.sort.key
  const sort = { key: sortKey, direction: view.sort.direction }

  const selectedHost = hosts.find((host) => host.id === activeHostId)
  const hostOffline = getHostStatus(selectedHost) === 'offline'

  const isStale = isSnapshotStale(visibleCollectedAt, data?.interval_ms)
  const reportIntervalMs = getReportIntervalMs(data?.interval_ms)

  // The agent sends only the busiest processes, plus the host's real totals.
  // An older agent sends no totals; then only the listed processes are known.
  const listedCount = visibleProcesses.length
  const totalKnown = data?.total_count != null
  const totalCount = totalKnown ? data.total_count : listedCount
  const stateCounts = data?.state_counts ?? null
  const runningCount = stateCounts
    ? (stateCounts.running ?? 0)
    : visibleProcesses.filter((process) => getProcessState(process) === 'running').length
  const stateNotReported =
    stateCounts !== null && totalCount > 0 && (stateCounts.unknown ?? 0) === totalCount

  const topCpu = pickMax(visibleProcesses, 'cpu')
  const topMemory = pickMax(visibleProcesses, 'memory')
  const highestCpuPid = topCpu ? topCpu.pid : null

  const rows = useMemo(() => {
    const query = search.trim().toLowerCase()
    const matches = (process) =>
      process.name.toLowerCase().includes(query) || String(process.pid).includes(query)

    let list = grouped ? groups : visibleProcesses

    if (query) {
      list = list.filter((row) =>
        grouped
          ? row.name.toLowerCase().includes(query) || row.processes.some(matches)
          : matches(row)
      )
    }

    if (status !== 'all') {
      list = list.filter((process) => getProcessState(process) === status)
    }

    return sortProcesses(list, sortKey, view.sort.direction)
  }, [grouped, groups, visibleProcesses, search, status, sortKey, view.sort.direction])

  const handleSort = (key) =>
    setView((current) => ({ ...current, sort: nextSort(sort, key) }))

  const toggleDirection = () =>
    setView((current) => ({
      ...current,
      sort: { key: sortKey, direction: sort.direction === 'asc' ? 'desc' : 'asc' },
    }))

  const timeClass = hostOffline
    ? 'text-red-400'
    : isStale
      ? 'text-amber-400'
      : 'text-emerald-400'

  return (
    <div>
      {/* HEADER */}
      <div className="flex justify-between items-center mb-8">
        <div>
          <h1 className="text-3xl font-bold text-white">Process Monitor</h1>

          <p className="text-gray-400 mt-1">
            The busiest processes on the selected host, as reported by its agent.
          </p>
        </div>

        <div className="flex flex-col items-end gap-2">
          <HostSelector
            hosts={hosts}
            selectedHostId={activeHostId}
            onChange={changeHost}
          />

          {visibleCollectedAt && (
            <div data-testid="processes-updated" className={`text-sm ${timeClass}`}>
              {isStale || hostOffline ? '● Last reported ' : '● Reported '}
              {formatTime(visibleCollectedAt)}
            </div>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-6 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-300"
        >
          Could not load processes. Retrying…
        </div>
      )}

      {!hostsLoading && hosts.length > 0 && hostParam && !linkedHost && (
        <div className="mb-6 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-300">
          The host in this link was not found. Showing another host.
        </div>
      )}

      {hostsError && hosts.length === 0 && (
        <div className="mb-6">
          <LoadError message={hostsError} onRetry={() => refetchHosts()} />
        </div>
      )}

      {!hostsLoading && !hostsError && hosts.length === 0 && (
        <div className="mb-6 rounded-lg border border-[#2a2a2a] bg-[#1a1a1a] px-4 py-6 text-center text-gray-400">
          No hosts yet. Register a host and start its agent to see its processes.
        </div>
      )}

      {hosts.length > 0 && hasData && !hasSnapshot && (
        <div className="mb-6 rounded-lg border border-[#2a2a2a] bg-[#1a1a1a] px-4 py-6 text-center text-gray-400">
          This host has not reported any processes yet. Update its agent and
          make sure PROCESS_INTERVAL_MS is not set to 0.
        </div>
      )}

      {hostOffline && (
        <div
          data-testid="processes-offline"
          className="mb-6 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300"
        >
          This host is offline. The list below is the last one its agent reported.
        </div>
      )}

      {!hostOffline && isStale && (
        <div
          data-testid="processes-stale"
          className="mb-6 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-300"
        >
          This list is more than {formatDuration(getStaleAfterMs(data?.interval_ms))} old.
          The host's agent may be offline.
        </div>
      )}

      {/* SUMMARY */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-8">
        <SummaryCard
          title="Total Processes"
          testId="processes-total"
          loading={loading}
          value={hasSnapshot ? totalCount : '—'}
          note={
            !hasSnapshot
              ? '--'
              : totalKnown
                ? `${listedCount} busiest listed below`
                : 'Busiest only; this agent does not report a total'
          }
        />

        <SummaryCard
          title="Running"
          testId="processes-running"
          loading={loading}
          value={hasSnapshot ? runningCount : '—'}
          note={
            !hasSnapshot
              ? '--'
              : stateNotReported
                ? 'This OS does not report process state'
                : stateCounts
                  ? 'Across all processes on the host'
                  : 'Busiest only; this agent does not report states'
          }
        />

        <SummaryCard
          title="Highest Memory"
          loading={loading}
          value={topMemory ? `${topMemory.memory ?? 0} MB` : '—'}
          note={topMemory ? topMemory.name : '--'}
        />

        <SummaryCard
          title="Highest CPU"
          loading={loading}
          value={topCpu ? `${(topCpu.cpu ?? 0).toFixed(1)}%` : '—'}
          note={topCpu ? topCpu.name : '--'}
        />
      </div>

      <ProcessActivityFeed hostId={activeHostId} refreshKey={data?.collected_at ?? null} />

      {/* CONTROLS */}
      <div className="grid md:grid-cols-5 gap-4 mb-8">
        <input
          placeholder="Search PID or Process..."
          aria-label="Search PID or process name"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="bg-[#1a1a1a] border border-[#2a2a2a] rounded-lg px-4 py-2 outline-none focus:border-emerald-400"
        />

        <select
          aria-label="Filter by status"
          value={status}
          disabled={grouped}
          title={grouped ? 'Status filtering applies to individual processes' : undefined}
          onChange={(e) => setView((current) => ({ ...current, status: e.target.value }))}
          className="bg-[#1a1a1a] border border-[#2a2a2a] rounded-lg px-4 py-2 disabled:opacity-50"
        >
          <option value="all">All Status</option>
          {STATE_ORDER.map((state) => (
            <option key={state} value={state}>
              {STATE_META[state].label}
            </option>
          ))}
        </select>

        <select
          aria-label="Sort by"
          value={sortKey === 'count' ? 'pid' : sortKey}
          onChange={(e) => {
            const key = grouped && e.target.value === 'pid' ? 'count' : e.target.value

            setView((current) => ({
              ...current,
              sort: { key, direction: DEFAULT_DIRECTION[key] ?? 'desc' },
            }))
          }}
          className="bg-[#1a1a1a] border border-[#2a2a2a] rounded-lg px-4 py-2"
        >
          {SORT_OPTIONS.map((option) => (
            <option key={option.key} value={option.key}>
              {grouped && option.key === 'pid' ? 'Sort by Count' : option.label}
            </option>
          ))}
        </select>

        <button
          type="button"
          onClick={toggleDirection}
          aria-label={`Sorted ${sort.direction === 'asc' ? 'ascending' : 'descending'}. Click to reverse.`}
          className="bg-[#1a1a1a] border border-[#2a2a2a] rounded-lg px-4 py-2 text-left hover:border-emerald-400 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
        >
          {sort.direction === 'asc' ? '▲ Ascending' : '▼ Descending'}
        </button>

        <button
          type="button"
          aria-pressed={grouped}
          disabled={groups === null}
          title={groups === null ? 'Update the agent on this host to group processes' : undefined}
          onClick={() => setView((current) => ({ ...current, grouped: !grouped }))}
          className={`border rounded-lg px-4 py-2 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 disabled:opacity-50 ${
            grouped
              ? 'border-emerald-400 bg-emerald-400/10 text-emerald-400'
              : 'border-[#2a2a2a] bg-[#1a1a1a] hover:border-emerald-400'
          }`}
        >
          Group by name
        </button>
      </div>

      {/* TABLE */}
      <div className="bg-[#1a1a1a] rounded-xl border border-[#2a2a2a] overflow-hidden">
        <div className="max-h-[600px] overflow-auto">
          <ProcessTable
            key={activeHostId ?? 'none'}
            rows={rows}
            grouped={grouped}
            loading={loading}
            sort={sort}
            onSort={handleSort}
            cpuLabel={cpuCores ? 'CPU (% of host)' : 'CPU %'}
            highlightPid={linkedPid ?? highestCpuPid}
            hostId={activeHostId}
            trendRange={trendRange}
            refreshKey={data?.collected_at ?? null}
          />
        </div>

        <div className="flex flex-wrap justify-between items-center gap-2 px-4 py-3 border-t border-[#2a2a2a] text-sm text-gray-400">
          <span>
            {loading
              ? 'Loading processes...'
              : grouped
                ? `Showing ${rows.length} of ${groups.length} busiest names`
                : `Showing ${rows.length} of ${listedCount} listed${
                    totalKnown ? ` (host has ${totalCount} processes)` : ''
                  }`}
          </span>

          <label className="flex items-center gap-2">
            Trend range
            <select
              aria-label="Trend range"
              value={trendRange}
              onChange={(event) => setTrendRange(event.target.value)}
              className="rounded border border-[#3a3a3a] bg-[#202020] px-2 py-1 text-gray-200"
            >
              {TREND_RANGES.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>

          <span>
            {live
              ? 'Live updates'
              : `Checks every ${formatDuration(getPollIntervalMs(data?.interval_ms, false))}`}
            ; the agent reports about every {formatDuration(reportIntervalMs)}
          </span>
        </div>

        {cpuCores && (
          <p className="px-4 pb-3 text-xs text-gray-500">
            CPU is a share of the whole host: 100% means all {cpuCores} cores are busy.
            {grouped && ' Group memory counts shared memory once per process.'}
          </p>
        )}
      </div>
    </div>
  )
}
