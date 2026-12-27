import { useEffect, useMemo, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import api from '../services/api'
import { buildWaterfall, SPAN_KIND_STYLES } from '../utils/spanTree'
import { formatDateTime } from "../utils/dateTime";

function statusColor(status) {
  if (status >= 500) return 'text-red-400'
  if (status >= 400) return 'text-yellow-400'
  return 'text-emerald-400'
}

const KIND_LABELS = { http: 'HTTP', outbound: 'Outbound', db: 'DB', custom: 'Custom' }

export default function ApmTraceDetail() {
  const { ref } = useParams()
  const [searchParams] = useSearchParams()
  const hostId = searchParams.get('host_id')

  const [reloadKey, setReloadKey] = useState(0)
  // The latest response, tagged with the request it belongs to. Anything
  // from a different trace/host/retry is ignored, so loading is derived
  // rather than set synchronously and stale data can never show.
  const [result, setResult] = useState({ key: null, data: null, error: null })

  const requestKey = `${ref}|${hostId}|${reloadKey}`

  useEffect(() => {
    if (!hostId) return undefined

    let cancelled = false

    api
      .get(`/apm/traces/${encodeURIComponent(ref)}`, { params: { host_id: hostId } })
      .then((res) => {
        if (!cancelled) setResult({ key: requestKey, data: res.data, error: null })
      })
      .catch((err) => {
        if (cancelled) return
        setResult({
          key: requestKey,
          data: null,
          error:
            err?.response?.status === 404
              ? 'Trace not found. It may have been removed by retention.'
              : 'Failed to load this trace.'
        })
      })

    return () => {
      cancelled = true
    }
  }, [ref, hostId, requestKey])

  const current = result.key === requestKey
  const loading = Boolean(hostId) && !current
  const error = !hostId
    ? 'This link is missing its host. Open the trace from the APM page.'
    : current
      ? result.error
      : null
  const detail = current ? result.data : null

  const trace = detail?.trace
  const { rows, totalMs } = useMemo(
    () => buildWaterfall(detail?.spans || [], trace?.duration_ms || 0),
    [detail, trace]
  )

  return (
    <div className="space-y-6 text-white">
      <div>
        <Link
          to="/apm"
          className="text-sm text-gray-400 hover:text-white"
        >
          ← Back to APM
        </Link>
        {detail?.trace_id && (
          <Link
            to={`/logs?q=trace_id:${detail.trace_id}&range=7d`}
            className="ml-4 text-sm text-emerald-400 hover:underline"
          >
            View logs for this trace
          </Link>
        )}
      </div>

      {loading && <p className="text-sm text-gray-500">Loading trace...</p>}

      {!loading && error && (
        <div
          role="alert"
          className="flex items-center justify-between rounded-xl border border-red-500/40 bg-red-500/10 p-4 text-sm text-red-300"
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
      )}

      {!loading && !error && detail && (
        <>
          {/* HEADER */}
          <div>
            <h1 className="text-2xl font-bold break-all">
              {trace ? (
                <>
                  <span className="font-mono text-lg text-gray-400">{trace.method}</span>{' '}
                  {trace.route}
                </>
              ) : (
                'Trace'
              )}
            </h1>

            <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-sm text-gray-400">
              {trace && (
                <>
                  <span className={`font-semibold ${statusColor(trace.status_code)}`}>
                    {trace.status_code}
                  </span>
                  <span>{trace.duration_ms} ms</span>
                  <span>{formatDateTime(trace.timestamp)}</span>
                </>
              )}
              {detail.trace_id && (
                <span className="font-mono text-xs text-gray-500">
                  trace {detail.trace_id}
                </span>
              )}
            </div>
          </div>

          {/* WATERFALL */}
          <div className="bg-[#1a1a1a] border border-[#2a2a2a] rounded-xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-[#2a2a2a]">
              <h2 className="text-lg font-semibold">Waterfall</h2>

              <div className="flex gap-3 text-xs text-gray-400">
                {Object.entries(KIND_LABELS).map(([kind, label]) => (
                  <span key={kind} className="flex items-center gap-1">
                    <span className={`inline-block h-2 w-2 rounded-sm ${SPAN_KIND_STYLES[kind]}`} />
                    {label}
                  </span>
                ))}
              </div>
            </div>

            {!detail.has_spans ? (
              <p className="p-5 text-sm text-gray-500">
                No span detail was kept for this request. The agent keeps full
                detail for errors and slow requests and samples the rest, so
                fast successful requests are often recorded without spans.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <div className="min-w-[640px]">
                  <div className="flex border-b border-[#2a2a2a] text-xs uppercase tracking-widest text-gray-500">
                    <div className="w-72 shrink-0 px-5 py-2">Span</div>
                    <div className="flex-1 flex justify-between px-3 py-2">
                      <span>0 ms</span>
                      <span>{Math.round(totalMs)} ms</span>
                    </div>
                  </div>

                  {rows.map((row) => (
                    <div
                      key={row.span_id}
                      data-testid="span-row"
                      className="flex items-center border-b border-[#2a2a2a] last:border-0 text-sm"
                    >
                      <div
                        className="w-72 shrink-0 px-5 py-2 truncate"
                        style={{ paddingLeft: `${20 + row.depth * 16}px` }}
                        title={`${row.name} (${row.duration_ms} ms)`}
                      >
                        <span
                          className={row.status === 'error' ? 'text-red-400' : 'text-gray-200'}
                        >
                          {row.name}
                        </span>
                      </div>

                      <div className="relative flex-1 h-6 mx-3">
                        <div
                          className={`absolute top-1 h-4 rounded-sm ${SPAN_KIND_STYLES[row.kind] || 'bg-gray-500'} ${
                            row.status === 'error' ? 'ring-2 ring-red-400' : ''
                          }`}
                          style={{
                            left: `${row.leftPct}%`,
                            width: `${Math.min(row.widthPct, 100 - row.leftPct)}%`
                          }}
                        />
                        <span
                          className="absolute top-0 text-xs text-gray-400 whitespace-nowrap"
                          style={{
                            left: `${Math.min(row.leftPct + row.widthPct, 90)}%`,
                            paddingLeft: '6px'
                          }}
                        >
                          {row.duration_ms} ms
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* EXCEPTIONS */}
          {detail.errors.length > 0 && (
            <div className="bg-[#1a1a1a] border border-[#2a2a2a] rounded-xl overflow-hidden">
              <h2 className="px-5 py-4 text-lg font-semibold border-b border-[#2a2a2a]">
                Exceptions
              </h2>

              {detail.errors.map((err, index) => (
                <div
                  key={`${err.error_class}-${index}`}
                  className="p-5 border-b border-[#2a2a2a] last:border-0"
                >
                  <p className="font-semibold text-red-400">{err.error_class}</p>
                  <p className="mt-1 text-sm text-gray-300 break-words">{err.message}</p>

                  {err.stack && (
                    <pre className="mt-3 max-h-64 overflow-auto rounded-lg bg-black/40 p-3 text-xs text-gray-400">
                      {err.stack}
                    </pre>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}
