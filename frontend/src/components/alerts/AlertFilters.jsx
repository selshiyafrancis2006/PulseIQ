const SEVERITIES = ['all', 'critical', 'warning', 'info']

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
  return (
    <div className="mb-6 space-y-3">
      <div className="flex gap-3 flex-wrap">
        {SEVERITIES.map((type) => (
          <button
            key={type}
            type="button"
            onClick={() => setFilter('severity', type === 'all' ? '' : type)}
            className={`px-4 py-2 rounded-lg text-sm ${
              (filters.severity || 'all') === type
                ? 'bg-emerald-500 text-black'
                : 'bg-[#151515] text-gray-400'
            }`}
          >
            {type}
          </button>
        ))}
      </div>

      <div className="flex gap-3 flex-wrap items-center">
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
          <option value="active">Active</option>
          <option value="resolved">Resolved</option>
        </select>

        <select
          aria-label="Kind"
          value={filters.kind || ''}
          onChange={(e) => setFilter('kind', e.target.value)}
          className={selectClass}
        >
          <option value="">All kinds</option>
          <option value="threshold">Threshold</option>
          <option value="no_data">No data</option>
          <option value="apm">APM</option>
          <option value="process">Process</option>
          <option value="host_offline">Host offline</option>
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
          <option value="acknowledged">Acknowledged</option>
          <option value="unacknowledged">Unacknowledged</option>
        </select>

        <select
          aria-label="Time range"
          value={filters.range || 'all'}
          onChange={(event) => setFilter('range', event.target.value)}
          className={selectClass}
        >
          <option value="all">All time</option>
          <option value="1h">Last hour</option>
          <option value="24h">Last 24 hours</option>
          <option value="7d">Last 7 days</option>
          <option value="custom">Custom range</option>
        </select>

        <select
          aria-label="Sort by"
          value={filters.sort || 'newest'}
          onChange={(event) => setFilter('sort', event.target.value)}
          className={selectClass}
        >
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
          <option value="severity">Severity</option>
          <option value="longest_open">Longest open</option>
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