import { useEffect, useRef, useState } from 'react'
import { Check } from 'lucide-react'
import HISTORY_FILTERS from '../../config/historyFilters'
import { severityConfig } from '../../config/alertSeverity'

const SEVERITIES = ['all', ...HISTORY_FILTERS.severity]

const LABELS = {
  status: { active: 'Active', resolved: 'Resolved' },
  kind: {
    threshold: 'Threshold',
    no_data: 'No data',
    apm: 'APM',
    process: 'Process',
    host_offline: 'Host offline'
  },
  acknowledgement: { acknowledged: 'Acknowledged', unacknowledged: 'Unacknowledged' },
  range: {
    all: 'All time',
    '1h': 'Last hour',
    '24h': 'Last 24 hours',
    '7d': 'Last 7 days',
    custom: 'Custom range'
  },
  sort: {
    newest: 'Newest first',
    oldest: 'Oldest first',
    severity: 'Severity',
    longest_open: 'Longest open'
  }
}

const options = (name) =>
  HISTORY_FILTERS[name].map((value) => (
    <option key={value} value={value}>{LABELS[name][value] ?? value}</option>
  ))

const selectClass =
  'bg-[#151515] border border-[#2a2a2a] rounded-lg px-3 py-2 text-sm text-gray-200'

export default function AlertFilters({
  filters,
  setFilter,
  hosts = [],
  metrics = [],
  rules = [],
  onClear,
  hasActiveFilters = false
}) {
  // Keep typing local and update the URL only after a 300 ms pause.
  const [searchText, setSearchText] = useState(filters.search || '')
  const pushedSearch = useRef(filters.search || '')
  const setFilterRef = useRef(setFilter)

  useEffect(() => {
    setFilterRef.current = setFilter
  })

  // Reflect URL changes, including browser Back/Forward and Clear filters.
  useEffect(() => {
    const fromUrl = filters.search || ''

    if (fromUrl !== pushedSearch.current) {
      pushedSearch.current = fromUrl
      setSearchText(fromUrl)
    }
  }, [filters.search])

  useEffect(() => {
    const next = searchText.trim()

    if (next === pushedSearch.current) return undefined

    const timer = setTimeout(() => {
      pushedSearch.current = next
      setFilterRef.current('search', next)
    }, 300)

    return () => clearTimeout(timer)
  }, [searchText])

  return (
    <div className="mb-6 space-y-3">
      <div role="group" aria-label="Severity" className="flex gap-3 flex-wrap">
        {SEVERITIES.map((type) => {
          const pressed = (filters.severity || 'all') === type
          const Icon = severityConfig[type]?.Icon

          return (
            <button
              key={type}
              type="button"
              aria-pressed={pressed}
              onClick={() => setFilter('severity', type === 'all' ? '' : type)}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm ${
                pressed
                  ? 'bg-emerald-500 text-black font-semibold'
                  : 'bg-[#151515] text-gray-400'
              }`}
            >
              {pressed && <Check aria-hidden="true" className="h-4 w-4" />}
              {Icon && <Icon aria-hidden="true" className="h-4 w-4" />}
              {type}
            </button>
          )
        })}
      </div>

      <div className="flex gap-3 flex-wrap items-center">
        <input
          type="search"
          aria-label="Search alerts"
          placeholder="Search host, metric, route, process or note"
          value={searchText}
          maxLength={100}
          onChange={(event) => setSearchText(event.target.value)}
          className={`${selectClass} min-w-[16rem]`}
        />
        <select
          aria-label="Host"
          value={filters.host}
          onChange={(e) => setFilter('host', e.target.value)}
          className={selectClass}
        >
          <option value="">All hosts</option>
          {hosts.map((host) => (
            <option key={host.id} value={String(host.id)}>{host.name}</option>
          ))}
        </select>

        <select
          aria-label="Metric"
          value={filters.metric}
          onChange={(e) => setFilter('metric', e.target.value)}
          className={selectClass}
        >
          <option value="">All metrics</option>
          {metrics.map((metric) => (
            <option key={metric} value={metric}>
              {metric.replace(/_/g, ' ')}
            </option>
          ))}
        </select>

        <select
          aria-label="Status"
          value={filters.status}
          onChange={(e) => setFilter('status', e.target.value)}
          className={selectClass}
        >
          <option value="">Any status</option>
          {options('status')}
        </select>

        <select
          aria-label="Kind"
          value={filters.kind || ''}
          onChange={(e) => setFilter('kind', e.target.value)}
          className={selectClass}
        >
          <option value="">All kinds</option>
          {options('kind')}
        </select>

        <select
          aria-label="Rule"
          value={filters.rule || ''}
          onChange={(e) => setFilter('rule', e.target.value)}
          className={selectClass}
        >
          <option value="">All rules</option>
          {rules.map((rule) => (
            <option key={rule.value} value={rule.value}>
              {rule.label}
            </option>
          ))}
        </select>

        <select
          aria-label="Acknowledgement"
          value={filters.acknowledgement || ''}
          onChange={(e) => setFilter('acknowledgement', e.target.value)}
          className={selectClass}
        >
          <option value="">All acknowledgement states</option>
          {options('acknowledgement')}
        </select>

        <select
          aria-label="Time range"
          value={filters.range || 'all'}
          onChange={(event) => setFilter('range', event.target.value)}
          className={selectClass}
        >
          {options('range')}
        </select>

        <select
          aria-label="Sort by"
          value={filters.sort || 'newest'}
          onChange={(event) => setFilter('sort', event.target.value)}
          className={selectClass}
        >
          {options('sort')}
        </select>

        {filters.range === 'custom' && (
          <>
            <input
              type="datetime-local"
              aria-label="From"
              value={filters.from || ''}
              onChange={(event) => setFilter('from', event.target.value)}
              className={selectClass}
            />
            <input
              type="datetime-local"
              aria-label="To"
              value={filters.to || ''}
              onChange={(event) => setFilter('to', event.target.value)}
              className={selectClass}
            />
          </>
        )}

        {hasActiveFilters && (
          <button
            type="button"
            onClick={onClear}
            className="text-sm text-emerald-400 hover:underline"
          >
            Clear filters
          </button>
        )}
      </div>
    </div>
  )
}