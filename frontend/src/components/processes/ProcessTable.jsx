import { Fragment, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import {
  STATE_META,
  ariaSortFor,
  buildHistorySeries,
  getProcessKey,
  getProcessState,
  isSameInstance,
} from '../../utils/processes'
import useHostProcessHistory from '../../hooks/useHostProcessHistory'
import useHostProcessSparklines from '../../hooks/useHostProcessSparklines'
import { formatDateTime } from "../../utils/dateTime";

const COLUMN_COUNT = 5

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
          {active ? (sort.direction === 'asc' ? '\u25b2' : '\u25bc') : '\u2195'}
        </span>
      </button>
    </th>
  )
}

function ExpandButton({ expanded, onClick, label, indent = false }) {
  const Icon = expanded ? ChevronDown : ChevronRight

  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onClick}
      className={`inline-flex items-center gap-2 rounded text-left hover:text-emerald-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${indent ? 'pl-6' : ''}`}
    >
      <Icon size={14} aria-hidden="true" className="shrink-0 text-gray-500" />
      {label}
    </button>
  )
}

function MiniSparkline({ values, label }) {
  if (!Array.isArray(values) || values.length === 0) return null

  const width = 120
  const height = 24
  const numbers = values.map((value) => {
    const number = Number(value)
    return Number.isFinite(number) ? number : 0
  })
  const min = Math.min(...numbers, 0)
  const max = Math.max(...numbers, 1)
  const spread = max - min || 1
  const points = numbers.map((value, index) => {
    const x = 2 + (index / Math.max(numbers.length - 1, 1)) * 116
    const y = 22 - ((value - min) / spread) * 20
    return `${x},${y}`
  }).join(' ')

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={label}
      className="mt-2 h-6 w-full max-w-[120px]"
      preserveAspectRatio="none"
    >
      <polyline
        points={points}
        fill="none"
        stroke="#34d399"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
function UsageCell({ text, percent, sparklineValues, sparklineLabel }) {
  return (
    <td className="p-4 min-w-[180px]">
      <div className="text-sm mb-1 text-emerald-400">{text}</div>

      <div className="w-full h-2 bg-[#2a2a2a] rounded-full overflow-hidden">
        <div
          className="h-full bg-emerald-400 rounded-full"
          style={{ width: `${Math.min(percent, 100)}%` }}
        />
      </div>
      <MiniSparkline values={sparklineValues} label={sparklineLabel} />
    </td>
  )
}

function Detail({ label, value, wide = false }) {
  return (
    <div className={wide ? 'col-span-full' : ''}>
      <dt className="text-xs text-gray-500">{label}</dt>
      <dd className="text-sm text-gray-200 break-all">{value ?? '\u2014'}</dd>
    </div>
  )
}


function HistoryChart({ samples, field, label, unit, stroke, bucketSeconds = 0 }) {
  const width = 520
  const height = 110
  const padding = 8
  const { points, segments, start, end } = buildHistorySeries(samples, field, bucketSeconds)

  if (points.length === 0) return null

  const values = points.map((point) => point.value)
  const max = Math.max(...values, 1)
  const min = Math.min(...values, 0)
  const spread = max - min || 1
  const span = end - start

  // Placed by time, so a day with many points is not wider than a day with few
  const xOf = (point) =>
    span === 0
      ? width / 2
      : padding + ((point.time - start) / span) * (width - padding * 2)
  const yOf = (point) =>
    height - padding - ((point.value - min) / spread) * (height - padding * 2)

  const latest = values[values.length - 1]

  return (
    <div className="rounded-lg border border-[#2a2a2a] bg-[#1a1a1a] p-3 min-w-0">
      <div className="flex items-center justify-between gap-2 mb-2">
        <p className="text-sm text-gray-300">{label}</p>
        <p className="text-sm font-semibold" style={{ color: stroke }}>
          {latest.toFixed(2)} {unit}
        </p>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`${label} trend`}
        className="w-full h-24 overflow-visible"
        preserveAspectRatio="none"
      >
        <line
          x1={padding}
          y1={height - padding}
          x2={width - padding}
          y2={height - padding}
          stroke="#3a3a3a"
          strokeWidth="1"
        />
        {segments
          .filter((segment) => segment.length > 1)
          .map((segment) => (
            <polyline
              key={segment[0].time}
              data-testid="history-line"
              points={segment.map((point) => `${xOf(point)},${yOf(point)}`).join(' ')}
              fill="none"
              stroke={stroke}
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}
        {points.map((point, index) => (
          <circle
            key={`${point.sample.timestamp}-${index}`}
            cx={xOf(point)}
            cy={yOf(point)}
            r="2.5"
            fill={stroke}
          >
            <title>
              {formatDateTime(point.time)}: {point.value.toFixed(2)} {unit}
            </title>
          </circle>
        ))}
      </svg>
      <div className="flex justify-between text-[10px] text-gray-500">
        <span>{formatDateTime(start)}</span>
        <span>{formatDateTime(end)}</span>
      </div>
      {segments.length > 1 && (
        <p className="mt-1 text-[10px] text-gray-500">
          Breaks in the line are periods with no recorded data.
        </p>
      )}
    </div>
  )
}

function ProcessHistory({ data, loading, error, range, onRangeChange }) {
  const samples = data?.samples ?? []

  return (
    <section
      aria-label="Process history"
      data-testid="process-history"
      className="mt-4 border-t border-[#2a2a2a] pt-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <h3 className="text-sm font-semibold text-white">
          CPU and memory history
        </h3>

        <label className="flex items-center gap-2 text-xs text-gray-400">
          Time range
          <select
            aria-label="Process history range"
            value={range}
            onChange={(event) => onRangeChange(event.target.value)}
            className="rounded border border-[#3a3a3a] bg-[#202020] px-2 py-1 text-gray-200"
          >
            <option value="1h">Last hour</option>
            <option value="6h">Last 6 hours</option>
            <option value="24h">Last 24 hours</option>
            <option value="7d">Last 7 days</option>
          </select>
        </label>
      </div>

      {loading && (
        <p role="status" className="text-sm text-gray-400 py-4">
          Loading process history...
        </p>
      )}

      {!loading && error && (
        <p role="alert" className="text-sm text-red-400 py-3">
          Unable to load process history.
        </p>
      )}

      {!loading && !error && samples.length === 0 && (
        <p className="text-sm text-gray-500 py-3">
          No history recorded for this process in the selected range.
        </p>
      )}

      {!loading && !error && samples.length > 0 && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
          <HistoryChart
            samples={samples}
            field="cpu"
            label="CPU usage"
            unit="%"
            stroke="#34d399"
            bucketSeconds={data?.bucket_seconds ?? 0}
          />
          <HistoryChart
            samples={samples}
            field="memory"
            label="Memory usage"
            unit="MB"
            stroke="#60a5fa"
            bucketSeconds={data?.bucket_seconds ?? 0}
          />
        </div>
      )}
    </section>
  )
}
function ProcessRow({ process, maxMemory, highlight, expanded, onToggle, indent, pidLabel, hostId, sparkline, refreshKey }) {
  const [historyRange, setHistoryRange] = useState('1h')
  const { data: historyData, error: historyError, loading: historyLoading } =
    useHostProcessHistory(
      hostId,
      process.pid,
      historyRange,
      expanded,
      process.started_at,
      refreshKey
    )
  const state = getProcessState(process)

  return (
    <Fragment>
      <tr
        className={`border-b border-[#2a2a2a] hover:bg-[#202020] transition-colors ${
          highlight ? 'bg-emerald-400/5' : ''
        }`}
      >
        <td className="p-4 font-medium text-white">
          <ExpandButton
            expanded={expanded}
            onClick={onToggle}
            label={process.name}
            indent={indent}
          />
        </td>

        <td className="p-4 text-gray-400">{pidLabel ?? process.pid}</td>

        <UsageCell
          text={`${(process.cpu ?? 0).toFixed(2)}%`}
          percent={process.cpu ?? 0}
          sparklineValues={sparkline?.samples?.map((sample) => sample.cpu)}
          sparklineLabel={`CPU sparkline for ${process.name} (PID ${process.pid})`}
        />

        <UsageCell
          text={`${process.memory ?? 0} MB`}
          percent={((process.memory ?? 0) / maxMemory) * 100}
          sparklineValues={sparkline?.samples?.map((sample) => sample.memory)}
          sparklineLabel={`Memory sparkline for ${process.name} (PID ${process.pid})`}
        />

        {/* Status: the state the OS reported */}
        <td className="p-4">
          <span
            className={`px-3 py-1 rounded-full text-xs font-medium ${STATE_META[state].badge}`}
          >
            {STATE_META[state].label}
          </span>
        </td>
      </tr>

      {expanded && (
        <tr className="border-b border-[#2a2a2a] bg-[#151515]">
          <td colSpan={COLUMN_COUNT} className="px-4 py-3">
            <dl
              data-testid={`process-details-${process.pid}`}
              className="grid grid-cols-2 gap-3 md:grid-cols-4"
            >
              <Detail label="Parent PID" value={process.ppid} />
              <Detail label="User" value={process.user} />
              <Detail
                label="Started"
                value={process.started_at && formatDateTime(process.started_at)}
              />
              <Detail label="Threads" value={process.threads} />
              <Detail
                wide
                label="Command"
                value={
                  process.command ??
                  'Not reported (the agent sends it only when PROCESS_COMMAND_ENABLED=true)'
                }
              />
            </dl>
            <ProcessHistory
              data={historyData}
              loading={historyLoading}
              error={historyError}
              range={historyRange}
              onRangeChange={setHistoryRange}
            />
          </td>
        </tr>
      )}
    </Fragment>
  )
}

function SkeletonRows() {
  return Array.from({ length: 6 }, (_, row) => (
    <tr key={row} aria-hidden="true" className="border-b border-[#2a2a2a]">
      {Array.from({ length: COLUMN_COUNT }, (_, cell) => (
        <td key={cell} className="p-4">
          <div className="h-4 rounded bg-[#2a2a2a] animate-pulse" />
        </td>
      ))}
    </tr>
  ))
}

// `rows` are processes, or name groups when `grouped` is true
export default function ProcessTable({
  rows,
  grouped,
  loading,
  sort,
  onSort,
  cpuLabel,
  highlightPid,
  hostId,
  trendRange = '1h',
  refreshKey = null,
}) {
  const [expanded, setExpanded] = useState(() => new Set())
  const { data: sparklineData } = useHostProcessSparklines(
    hostId,
    rows.length > 0,
    trendRange,
    refreshKey
  )
  const sparklineByPid = new Map((sparklineData?.sparklines ?? []).map((item) => [String(item.pid), item]))

  // Only a trend of this very process, not of an earlier one with its PID.
  const sparklineFor = (process) => {
    const item = sparklineByPid.get(String(process.pid))

    return item && isSameInstance(process, item) ? item : undefined
  }

  const toggle = (key) =>
    setExpanded((current) => {
      const next = new Set(current)

      if (!next.delete(key)) next.add(key)

      return next
    })

  const maxMemory = Math.max(...rows.map((row) => row.memory ?? 0), 1)

  return (
    <table className="w-full" aria-busy={loading}>
      <thead className="sticky top-0 bg-[#1a1a1a] z-10">
        <tr className="border-b border-[#2a2a2a]">
          <SortHeader label="Process" sortKey="name" sort={sort} onSort={onSort} />
          {grouped ? (
            <SortHeader label="Count" sortKey="count" sort={sort} onSort={onSort} />
          ) : (
            <SortHeader label="PID" sortKey="pid" sort={sort} onSort={onSort} />
          )}
          <SortHeader label={cpuLabel} sortKey="cpu" sort={sort} onSort={onSort} />
          <SortHeader label="Memory" sortKey="memory" sort={sort} onSort={onSort} />
          <th scope="col" className="text-left p-4">Status</th>
        </tr>
      </thead>

      <tbody>
        {loading && <SkeletonRows />}

        {!loading && !grouped &&
          rows.map((process) => (
            <ProcessRow
              key={getProcessKey(process)}
              process={process}
              hostId={hostId}
              sparkline={sparklineFor(process)}
              refreshKey={refreshKey}
              maxMemory={maxMemory}
              highlight={process.pid === highlightPid}
              expanded={expanded.has(`pid:${getProcessKey(process)}`)}
              onToggle={() => toggle(`pid:${getProcessKey(process)}`)}
            />
          ))}

        {!loading && grouped &&
          rows.map((group) => {
            const open = expanded.has(`group:${group.name}`)
            const members = group.processes ?? []
            const hidden = group.count - members.length

            return (
              <Fragment key={group.name}>
                <tr className="border-b border-[#2a2a2a] hover:bg-[#202020]">
                  <td className="p-4 font-medium text-white">
                    <ExpandButton
                      expanded={open}
                      onClick={() => toggle(`group:${group.name}`)}
                      label={group.name}
                    />
                  </td>
                  <td className="p-4 text-gray-400">{group.count}</td>
                  <UsageCell text={`${(group.cpu ?? 0).toFixed(2)}%`} percent={group.cpu ?? 0} />
                  <UsageCell
                    text={`${group.memory ?? 0} MB`}
                    percent={((group.memory ?? 0) / maxMemory) * 100}
                  />
                  <td className="p-4 text-gray-500">{'\u2014'}</td>
                </tr>

                {open &&
                  members.map((process) => (
                    <ProcessRow
                      key={getProcessKey(process)}
                      indent
                      pidLabel={`PID ${process.pid}`}
                      process={process}
                      hostId={hostId}
                      sparkline={sparklineFor(process)}
                      refreshKey={refreshKey}
                      maxMemory={maxMemory}
                      expanded={expanded.has(`pid:${getProcessKey(process)}`)}
                      onToggle={() => toggle(`pid:${getProcessKey(process)}`)}
                    />
                  ))}

                {open && hidden > 0 && (
                  <tr className="border-b border-[#2a2a2a]">
                    <td colSpan={COLUMN_COUNT} className="px-4 py-2 pl-10 text-xs text-gray-500">
                      {hidden} more not listed. The totals above include them.
                    </td>
                  </tr>
                )}
              </Fragment>
            )
          })}
      </tbody>
    </table>
  )
}
