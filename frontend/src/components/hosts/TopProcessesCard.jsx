import { Link } from 'react-router-dom'
import useHostProcesses from '../../hooks/useHostProcesses'
import { isSnapshotStale, sortProcesses } from '../../utils/processes'

const TOP_COUNT = 5

// The busiest processes of one host, with a link to the full Processes page
export default function TopProcessesCard({ hostId }) {
  const { data, error, loading } = useHostProcesses(hostId)

  const processes = Array.isArray(data?.processes) ? data.processes : []
  const top = sortProcesses(processes, 'cpu', 'desc').slice(0, TOP_COUNT)
  const stale = isSnapshotStale(data?.collected_at, data?.interval_ms)

  return (
    <section
      aria-label="Top processes"
      className="overflow-hidden rounded-xl border border-[#2a2a2a] bg-[#0d0d0d]"
    >
      <div className="flex items-center justify-between border-b border-[#2a2a2a] bg-[#141414] px-5 py-3">
        <h2 className="text-sm font-semibold text-white">
          Top processes
          {stale && <span className="ml-2 text-xs font-normal text-amber-400">Out of date</span>}
        </h2>

        <Link
          to={`/processes?host=${hostId}`}
          className="text-sm text-emerald-400 hover:underline"
        >
          View all
        </Link>
      </div>

      {top.length === 0 ? (
        <p className="px-5 py-4 text-sm text-gray-400">
          {loading
            ? 'Loading processes...'
            : error
              ? 'Could not load processes.'
              : 'No processes reported yet.'}
        </p>
      ) : (
        <ul className="divide-y divide-[#1f1f1f]">
          {top.map((process) => (
            <li
              key={process.pid}
              className="flex items-center justify-between gap-4 px-5 py-2 text-sm"
            >
              <span className="min-w-0 truncate text-white">
                {process.name} <span className="text-gray-500">({process.pid})</span>
              </span>

              <span className="shrink-0 text-gray-300">
                CPU {(process.cpu ?? 0).toFixed(1)}% · {process.memory ?? 0} MB
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
