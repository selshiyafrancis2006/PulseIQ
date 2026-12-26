import { Search, RotateCw, Filter } from "lucide-react";

export default function ServiceHealthToolbar({
  search,
  setSearch,
  statusFilter,
  setStatusFilter,
  typeFilter,
  setTypeFilter,
  range,
  setRange,
  sort,
  setSort,
  onRefresh,
}) {
  return (
    <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
      <div className="relative w-full max-w-md">
        <Search
          size={18}
          className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500"
        />

        <input
          type="text"
          aria-label="Search services"
          placeholder="Search services..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full bg-[#161B22] border border-gray-700 rounded-lg pl-10 pr-4 py-2.5 text-white placeholder-gray-500 focus:outline-none focus:border-emerald-500"
        />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative">
          <Filter
            size={16}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 pointer-events-none"
          />

          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="appearance-none bg-[#161B22] border border-gray-700 rounded-lg pl-10 pr-8 py-2.5 text-white focus:outline-none focus:border-emerald-500"
          >
            <option value="All">All Status</option>
            <option value="Healthy">Healthy</option>
            <option value="Degraded">Degraded</option>
            <option value="Down">Down</option>
            <option value="No data">No data</option>
            <option value="Maintenance">Maintenance</option>
          </select>
        </div>

        <select
          aria-label="Filter by service type"
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          className="appearance-none bg-[#161B22] border border-gray-700 rounded-lg px-4 py-2.5 text-white focus:outline-none focus:border-emerald-500"
        >
          <option value="All">All Types</option>
          <option value="group">Groups</option>
          <option value="monitor">Monitors</option>
          <option value="apm">APM</option>
          <option value="host">Hosts</option>
        </select>

        <select
          aria-label="Time range"
          value={range}
          onChange={(e) => setRange(e.target.value)}
          className="appearance-none bg-[#161B22] border border-gray-700 rounded-lg px-4 py-2.5 text-white focus:outline-none focus:border-emerald-500"
        >
          <option value="1h">Last hour</option>
          <option value="24h">Last 24 hours</option>
          <option value="7d">Last 7 days</option>
        </select>

        <select
          aria-label="Sort services"
          value={sort}
          onChange={(e) => setSort(e.target.value)}
          className="appearance-none bg-[#161B22] border border-gray-700 rounded-lg px-4 py-2.5 text-white focus:outline-none focus:border-emerald-500"
        >
          <option value="worst">Worst first</option>
          <option value="name">Name</option>
        </select>

        <button
          type="button"
          onClick={onRefresh}
          className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 px-4 py-2.5 rounded-lg transition-colors"
        >
          <RotateCw size={18} />
          Refresh
        </button>
      </div>
    </div>
  );
}
