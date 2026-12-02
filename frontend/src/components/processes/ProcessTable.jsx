import { Fragment, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { STATE_META, ariaSortFor, getProcessState } from '../../utils/processes'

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
          {active ? (sort.direction === 'asc' ? '▲' : '▼') : '↕'}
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

function UsageCell({ text, percent }) {
  return (
    <td className="p-4 min-w-[180px]">
      <div className="text-sm mb-1 text-emerald-400">{text}</div>

      <div className="w-full h-2 bg-[#2a2a2a] rounded-full overflow-hidden">
        <div
          className="h-full bg-emerald-400 rounded-full"
          style={{ width: `${Math.min(percent, 100)}%` }}
        />
      </div>
    </td>
  )
}

function Detail({ label, value, wide = false }) {
  return (
    <div className={wide ? 'col-span-full' : ''}>
      <dt className="text-xs text-gray-500">{label}</dt>
      <dd className="text-sm text-gray-200 break-all">{value ?? '—'}</dd>
    </div>
  )
}

function ProcessRow({ process, maxMemory, highlight, expanded, onToggle, indent, pidLabel }) {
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

        <UsageCell text={`${(process.cpu ?? 0).toFixed(2)}%`} percent={process.cpu ?? 0} />

        <UsageCell
          text={`${process.memory ?? 0} MB`}
          percent={((process.memory ?? 0) / maxMemory) * 100}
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
                value={process.started_at && new Date(process.started_at).toLocaleString()}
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
}) {
  const [expanded, setExpanded] = useState(() => new Set())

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
              key={process.pid}
              process={process}
              maxMemory={maxMemory}
              highlight={process.pid === highlightPid}
              expanded={expanded.has(`pid:${process.pid}`)}
              onToggle={() => toggle(`pid:${process.pid}`)}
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
                  <td className="p-4 text-gray-500">—</td>
                </tr>

                {open &&
                  members.map((process) => (
                    <ProcessRow
                      key={process.pid}
                      indent
                      pidLabel={`PID ${process.pid}`}
                      process={process}
                      maxMemory={maxMemory}
                      expanded={expanded.has(`pid:${process.pid}`)}
                      onToggle={() => toggle(`pid:${process.pid}`)}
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
