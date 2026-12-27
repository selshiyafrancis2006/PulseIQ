import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import api from '../../services/api'
import usePageVisible from '../../hooks/usePageVisible'
import { formatDateTime } from "../../utils/dateTime";

const RANGES = ['1h', '6h', '24h', '7d']
const REFRESH_MS = 15000

export default function ErrorGroups({ hostId }) {
  const visible = usePageVisible()

  const [range, setRange] = useState('24h')
  const [reloadKey, setReloadKey] = useState(0)
  // Latest response tagged with the request (host/range/retry) it answers;
  // responses for any other request are ignored, so rows from a previous
  // host or range never show and "loading" needs no synchronous reset.
  const [result, setResult] = useState({ key: null, groups: [], error: null })
  const [expandedState, setExpandedState] = useState({ key: null, set: new Set() })

  const requestKey = `${hostId}|${range}|${reloadKey}`

  useEffect(() => {
    if (!hostId) return undefined

    let cancelled = false

    const run = () =>
      api
        .get('/apm/errors', { params: { host_id: hostId, range } })
        .then((res) => {
          if (!cancelled) {
            setResult({ key: requestKey, groups: Array.isArray(res.data) ? res.data : [], error: null })
          }
        })
        .catch((err) => {
          if (cancelled) return
          console.error('Failed to fetch APM errors:', err)
          setResult({ key: requestKey, groups: [], error: 'Failed to load errors.' })
        })

    run()

    // Poll only while the tab is visible.
    const interval = visible ? setInterval(run, REFRESH_MS) : null

    return () => {
      cancelled = true
      if (interval) clearInterval(interval)
    }
  }, [hostId, range, requestKey, visible])

  const current = result.key === requestKey
  const loading = !current
  const error = current ? result.error : null
  const groups = current ? result.groups : []
  const expanded = expandedState.key === requestKey ? expandedState.set : new Set()

  const toggle = (fingerprint) =>
    setExpandedState((prev) => {
      const set = new Set(prev.key === requestKey ? prev.set : [])
      if (set.has(fingerprint)) set.delete(fingerprint)
      else set.add(fingerprint)
      return { key: requestKey, set }
    })

  return (
    <div className="bg-[#1a1a1a] border border-[#2a2a2a] rounded-xl overflow-hidden">
      <div className="flex items-center justify-between px-5 py-4 border-b border-[#2a2a2a]">
        <h2 className="text-lg font-semibold">Errors</h2>

        <select
          aria-label="Error range"
          value={range}
          onChange={(e) => setRange(e.target.value)}
          className="rounded-lg border border-[#2a2a2a] bg-[#111] px-3 py-1 text-sm"
        >
          {RANGES.map((r) => (
            <option key={r} value={r}>
              Last {r}
            </option>
          ))}
        </select>
      </div>

      {error ? (
        <div
          role="alert"
          className="flex items-center justify-between p-5 text-sm text-red-300"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setReloadKey((k) => k + 1)}
            className="rounded-lg border border-red-400/50 px-3 py-1 hover:bg-red-500/20"
          >
            Retry
          </button>
        </div>
      ) : loading ? (
        <p className="p-5 text-sm text-gray-500">Loading...</p>
      ) : groups.length === 0 ? (
        <p className="p-5 text-sm text-gray-500">
          No exceptions captured in this time range. Add{' '}
          <code className="text-gray-300">app.use(pulseiqApm.errorHandler())</code>{' '}
          after your routes to record them.
        </p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-[#2a2a2a] text-left text-gray-500 uppercase text-xs tracking-widest">
              <th className="px-5 py-3">Exception</th>
              <th className="px-5 py-3">Route</th>
              <th className="px-5 py-3">Count</th>
              <th className="px-5 py-3">First seen</th>
              <th className="px-5 py-3">Last seen</th>
              <th className="px-5 py-3" />
            </tr>
          </thead>
          <tbody>
            {groups.map((group) => (
              <FragmentRows
                key={group.fingerprint}
                group={group}
                hostId={hostId}
                open={expanded.has(group.fingerprint)}
                onToggle={() => toggle(group.fingerprint)}
              />
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

function FragmentRows({ group, hostId, open, onToggle }) {
  return (
    <>
      <tr className="border-b border-[#2a2a2a] align-top">
        <td className="px-5 py-4">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            className="text-left"
          >
            <span className="font-semibold text-red-400">{group.error_class}</span>
            <span className="block max-w-md truncate text-gray-400">{group.message}</span>
          </button>
        </td>
        <td className="px-5 py-4 text-gray-400">
          {group.method && (
            <span className="font-mono text-xs mr-2">{group.method}</span>
          )}
          {group.route}
        </td>
        <td className="px-5 py-4 font-semibold">{group.count}</td>
        <td className="px-5 py-4 text-gray-400">
          {formatDateTime(group.first_seen)}
        </td>
        <td className="px-5 py-4 text-gray-400">
          {formatDateTime(group.last_seen)}
        </td>
        <td className="px-5 py-4">
          {group.last_trace_id && (
            <Link
              to={`/apm/traces/${group.last_trace_id}?host_id=${hostId}`}
              className="text-blue-400 hover:text-blue-300"
            >
              Latest trace
            </Link>
          )}
        </td>
      </tr>

      {open && group.stack && (
        <tr className="border-b border-[#2a2a2a]">
          <td colSpan={6} className="px-5 pb-4">
            <pre className="max-h-64 overflow-auto rounded-lg bg-black/40 p-3 text-xs text-gray-400">
              {group.stack}
            </pre>
          </td>
        </tr>
      )}
    </>
  )
}
