import { useState } from 'react'
import useHostProcessEvents from '../../hooks/useHostProcessEvents'
import { formatDateTime } from "../../utils/dateTime";

const RANGES = [
  { value: '1h', label: 'Last hour' },
  { value: '6h', label: 'Last 6 hours' },
  { value: '24h', label: 'Last 24 hours' },
  { value: '7d', label: 'Last 7 days' },
]

function formatEventTime(value) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Unknown time' : formatDateTime(date)
}

export default function ProcessActivityFeed({ hostId, refreshKey = null }) {
  const [range, setRange] = useState('24h')
  const { data, error, loading } = useHostProcessEvents(hostId, range, 20, true, refreshKey)
  const events = Array.isArray(data?.events) ? data.events : []

  return (
    <section
      aria-labelledby="process-activity-heading"
      className="mb-8 rounded-xl border border-[#2a2a2a] bg-[#1a1a1a] p-5"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="process-activity-heading" className="text-lg font-semibold text-white">
            Process Activity
          </h2>
          <p className="mt-1 text-sm text-gray-400">
            Recently started and exited processes on this host.
          </p>
        </div>

        <select
          aria-label="Process activity range"
          value={range}
          onChange={(event) => setRange(event.target.value)}
          className="rounded-lg border border-[#2a2a2a] bg-[#111] px-3 py-2 text-sm text-white"
        >
          {RANGES.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </select>
      </div>

      {loading && (
        <p role="status" className="py-4 text-sm text-gray-400">
          Loading process activity...
        </p>
      )}

      {error && (
        <p role="alert" className="py-4 text-sm text-amber-300">
          Unable to load process activity.
        </p>
      )}

      {!loading && !error && events.length === 0 && (
        <p className="py-4 text-sm text-gray-400">
          No process activity recorded in this range.
        </p>
      )}

      {!loading && !error && events.length > 0 && (
        <ol className="divide-y divide-[#2a2a2a]">
          {events.map((event) => {
            const started = event.event_type === 'PROCESS_STARTED'

            return (
              <li
                key={event.event_id}
                className="flex flex-wrap items-center justify-between gap-3 py-3"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <span
                    aria-label={started ? 'Process started' : 'Process exited'}
                    className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                      started ? 'bg-emerald-400' : 'bg-amber-400'
                    }`}
                  />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-white">
                      {event.name}
                    </p>
                    <p className="text-xs text-gray-500">PID {event.pid}</p>
                  </div>
                </div>

                <div className="text-right">
                  <p className={`text-xs font-medium ${
                    started ? 'text-emerald-400' : 'text-amber-400'
                  }`}>
                    {started ? 'Started' : 'Exited'}
                  </p>
                  <time className="text-xs text-gray-500" dateTime={event.occurred_at}>
                    {formatEventTime(event.occurred_at)}
                  </time>
                </div>
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}