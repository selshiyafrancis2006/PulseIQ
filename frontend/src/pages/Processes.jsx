import { useEffect, useMemo, useState } from 'react'
import { apiFetch } from '../utils/apiFetch'
import { API_BASE_URL } from '../config/api'
import useHosts from '../hooks/useHosts'
import HostSelector from '../components/shared/hostSelector'
import { getHostStatus } from '../utils/hostStatus'
import {
  DEFAULT_DIRECTION,
  DEFAULT_SORT,
  STATE_META,
  STATE_ORDER,
  ariaSortFor,
  formatDuration,
  getProcessState,
  getReportIntervalMs,
  getStaleAfterMs,
  isSnapshotStale,
  nextSort,
  sortProcesses,
} from '../utils/processes'

const REFRESH_INTERVAL_MS = 10000

// Stable reference, so "no processes yet" doesn't change on every render
const NO_PROCESSES = []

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

function SortHeader({ label, sortKey, sort, onSort }) {
  const active = sort.key === sortKey

  return (
    <th scope="col" aria-sort={ariaSortFor(sort, sortKey)} className="text-left p-4">
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className="inline-flex items-center gap-1 rounded hover:text-emerald-400 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
      >
        {label}
        <span
          aria-hidden="true"
          className={active ? 'text-emerald-400' : 'text-gray-600'}
        >
          {active ? (sort.direction === 'asc' ? '▲' : '▼') : '↕'}
        </span>
      </button>
    </th>
  )
}

export default function Processes() {
  const { hosts, selectedHostId, setSelectedHostId, loading: hostsLoading } = useHosts()

  // The last snapshot loaded, and the host it belongs to
  const [snapshot, setSnapshot] = useState(null)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState(DEFAULT_SORT)
  const [status, setStatus] = useState('all')

  useEffect(() => {
    if (!selectedHostId) return

    let ignore = false

    const fetchProcesses = async () => {
      try {
        const res = await apiFetch(
          `${API_BASE_URL}/api/hosts/${selectedHostId}/processes`
        )

        if (!res.ok) {
          throw new Error(`Request failed (${res.status})`)
        }

        const data = await res.json()

        if (ignore) return

        setSnapshot({
          hostId: selectedHostId,
          processes: Array.isArray(data.processes) ? data.processes : NO_PROCESSES,
          collectedAt: data.collected_at ? new Date(data.collected_at) : null,
          intervalMs: data.interval_ms ?? null,
          totalCount: data.total_count ?? null,
          stateCounts: data.state_counts ?? null,
        })
        setError('')
      } catch (err) {
        if (ignore) return

        console.error(err)
        setError('Could not load processes. Retrying\u2026')
      }
    }

    fetchProcesses()

    const interval = setInterval(fetchProcesses, REFRESH_INTERVAL_MS)

    return () => {
      ignore = true
      clearInterval(interval)
    }
  }, [selectedHostId])

  // Never show the previous host's processes under a newly selected host
  const visible = snapshot && snapshot.hostId === selectedHostId ? snapshot : null
  const hasLoadedSelectedHost = visible !== null
  const visibleProcesses = visible?.processes ?? NO_PROCESSES
  const visibleCollectedAt = visible?.collectedAt ?? null

  const selectedHost = hosts.find((host) => host.id === selectedHostId)
  const hostOffline = getHostStatus(selectedHost) === 'offline'

  const isStale = isSnapshotStale(visibleCollectedAt, visible?.intervalMs)
  const reportIntervalMs = getReportIntervalMs(visible?.intervalMs)

  // The agent sends only the busiest processes, plus the host's real totals.
  // An older agent sends no totals; then only the listed processes are known.
  const listedCount = visibleProcesses.length
  const totalKnown = visible?.totalCount != null
  const totalCount = totalKnown ? visible.totalCount : listedCount
  const stateCounts = visible?.stateCounts ?? null
  const runningCount = stateCounts
    ? (stateCounts.running ?? 0)
    : visibleProcesses.filter((process) => getProcessState(process) === 'running').length
  const stateNotReported =
    stateCounts !== null && totalCount > 0 && (stateCounts.unknown ?? 0) === totalCount

  const topCpu = pickMax(visibleProcesses, 'cpu')
  const topMemory = pickMax(visibleProcesses, 'memory')
  const highestCpuPid = topCpu ? topCpu.pid : null
  const maxMemory = Math.max(...visibleProcesses.map((process) => process.memory ?? 0), 1)

  const filteredProcesses = useMemo(() => {
    const query = search.trim().toLowerCase()
    let data = visibleProcesses

    if (query) {
      data = data.filter(
        (process) =>
          process.name.toLowerCase().includes(query) ||
          String(process.pid).includes(query)
      )
    }

    if (status !== 'all') {
      data = data.filter((process) => getProcessState(process) === status)
    }

    return sortProcesses(data, sort.key, sort.direction)
  }, [visibleProcesses, search, sort, status])

  const handleSort = (key) => setSort((current) => nextSort(current, key))

  const toggleDirection = () =>
    setSort((current) => ({
      ...current,
      direction: current.direction === 'asc' ? 'desc' : 'asc',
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
            selectedHostId={selectedHostId}
            onChange={setSelectedHostId}
          />

          {visibleCollectedAt && (
            <div data-testid="processes-updated" className={`text-sm ${timeClass}`}>
              {isStale || hostOffline ? '● Last reported ' : '● Reported '}
              {visibleCollectedAt.toLocaleTimeString()}
            </div>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-6 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-300"
        >
          {error}
        </div>
      )}

      {!hostsLoading && hosts.length === 0 && (
        <div className="mb-6 rounded-lg border border-[#2a2a2a] bg-[#1a1a1a] px-4 py-6 text-center text-gray-400">
          No hosts yet. Register a host and start its agent to see its processes.
        </div>
      )}

      {hosts.length > 0 && hasLoadedSelectedHost && visibleCollectedAt === null && (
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
          This list is more than {formatDuration(getStaleAfterMs(visible?.intervalMs))} old.
          The host's agent may be offline.
        </div>
      )}

      {/* SUMMARY */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-8">
        <div className="bg-[#1a1a1a] border border-[#2a2a2a] rounded-xl p-5">
          <p className="text-sm text-gray-400">Total Processes</p>

          <p
            data-testid="processes-total"
            className="text-3xl font-bold text-emerald-400 mt-2"
          >
            {totalCount}
          </p>

          <p className="text-xs text-gray-500 mt-1">
            {totalKnown
              ? `${listedCount} busiest listed below`
              : 'Busiest only; this agent does not report a total'}
          </p>
        </div>

        <div className="bg-[#1a1a1a] border border-[#2a2a2a] rounded-xl p-5">
          <p className="text-sm text-gray-400">Running</p>

          <p
            data-testid="processes-running"
            className="text-3xl font-bold text-emerald-400 mt-2"
          >
            {runningCount}
          </p>

          <p className="text-xs text-gray-500 mt-1">
            {stateNotReported
              ? 'This OS does not report process state'
              : stateCounts
                ? 'Across all processes on the host'
                : 'Busiest only; this agent does not report states'}
          </p>
        </div>

        <div className="bg-[#1a1a1a] border border-[#2a2a2a] rounded-xl p-5">
          <p className="text-sm text-gray-400">Highest Memory</p>

          <p className="text-3xl font-bold text-emerald-400 mt-2">
            {topMemory ? `${topMemory.memory ?? 0} MB` : '0 MB'}
          </p>

          <p className="text-xs text-gray-500 mt-1">
            {topMemory ? topMemory.name : '--'}
          </p>
        </div>

        <div className="bg-[#1a1a1a] border border-[#2a2a2a] rounded-xl p-5">
          <p className="text-sm text-gray-400">Highest CPU</p>

          <p className="text-3xl font-bold text-emerald-400 mt-2">
            {topCpu ? `${(topCpu.cpu ?? 0).toFixed(1)}%` : '0%'}
          </p>

          <p className="text-xs text-gray-500 mt-1">
            {topCpu ? topCpu.name : '--'}
          </p>
        </div>
      </div>

      {/* CONTROLS */}
      <div className="grid md:grid-cols-4 gap-4 mb-8">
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
          onChange={(e) => setStatus(e.target.value)}
          className="bg-[#1a1a1a] border border-[#2a2a2a] rounded-lg px-4 py-2"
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
          value={sort.key}
          onChange={(e) =>
            setSort({
              key: e.target.value,
              direction: DEFAULT_DIRECTION[e.target.value] ?? 'desc',
            })
          }
          className="bg-[#1a1a1a] border border-[#2a2a2a] rounded-lg px-4 py-2"
        >
          {SORT_OPTIONS.map((option) => (
            <option key={option.key} value={option.key}>
              {option.label}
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
      </div>

      {/* TABLE */}
      <div className="bg-[#1a1a1a] rounded-xl border border-[#2a2a2a] overflow-hidden">
        <div className="max-h-[600px] overflow-y-auto">
          <table className="w-full">
            <thead className="sticky top-0 bg-[#1a1a1a] z-10">
              <tr className="border-b border-[#2a2a2a]">
                <SortHeader label="Process" sortKey="name" sort={sort} onSort={handleSort} />
                <SortHeader label="PID" sortKey="pid" sort={sort} onSort={handleSort} />
                <SortHeader label="CPU %" sortKey="cpu" sort={sort} onSort={handleSort} />
                <SortHeader label="Memory" sortKey="memory" sort={sort} onSort={handleSort} />
                <th scope="col" className="text-left p-4">Status</th>
              </tr>
            </thead>

            <tbody>
              {filteredProcesses.map((process) => {
                const state = getProcessState(process)

                return (
                  <tr
                    key={process.pid}
                    className={`border-b border-[#2a2a2a] hover:bg-[#202020] transition-colors ${
                      process.pid === highestCpuPid ? 'bg-emerald-400/5' : ''
                    }`}
                  >
                    {/* Process */}
                    <td className="p-4 font-medium text-white">{process.name}</td>

                    {/* PID */}
                    <td className="p-4 text-gray-400">{process.pid}</td>

                    {/* CPU */}
                    <td className="p-4 min-w-[180px]">
                      <div className="flex justify-between text-sm mb-1">
                        <span className="text-emerald-400">
                          {(process.cpu ?? 0).toFixed(2)}%
                        </span>
                      </div>

                      <div className="w-full h-2 bg-[#2a2a2a] rounded-full overflow-hidden">
                        <div
                          className="h-full bg-emerald-400 rounded-full"
                          style={{ width: `${Math.min(process.cpu ?? 0, 100)}%` }}
                        />
                      </div>
                    </td>

                    {/* Memory */}
                    <td className="p-4 min-w-[180px]">
                      <div className="flex justify-between text-sm mb-1">
                        <span className="text-emerald-400">
                          {process.memory ?? 0} MB
                        </span>
                      </div>

                      <div className="w-full h-2 bg-[#2a2a2a] rounded-full overflow-hidden">
                        <div
                          className="h-full bg-emerald-400 rounded-full"
                          style={{
                            width: `${((process.memory ?? 0) / maxMemory) * 100}%`,
                          }}
                        />
                      </div>
                    </td>

                    {/* Status: the state the OS reported */}
                    <td className="p-4">
                      <span
                        className={`px-3 py-1 rounded-full text-xs font-medium ${STATE_META[state].badge}`}
                      >
                        {STATE_META[state].label}
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>

        <div className="flex justify-between items-center px-4 py-3 border-t border-[#2a2a2a] text-sm text-gray-400">
          <span>
            Showing {filteredProcesses.length} of {listedCount} listed
            {totalKnown ? ` (host has ${totalCount} processes)` : ''}
          </span>

          <span>
            Refreshes every {formatDuration(REFRESH_INTERVAL_MS)}; the agent reports
            about every {formatDuration(reportIntervalMs)}
          </span>
        </div>
      </div>
    </div>
  )
}
