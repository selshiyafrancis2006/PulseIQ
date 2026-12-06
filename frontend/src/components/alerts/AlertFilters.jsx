const SEVERITIES = ['all', 'critical', 'warning', 'info']

const selectClass =
  'bg-[#151515] border border-[#2a2a2a] rounded-lg px-3 py-2 text-sm text-gray-200'

export default function AlertFilters({
  filters,
  setFilter,
  hosts = [],
  metrics = [],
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
