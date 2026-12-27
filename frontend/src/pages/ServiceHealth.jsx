import { useMemo, useState } from "react";

import useServiceHealth from "../hooks/useServiceHealth";
import useServiceGroups from "../hooks/useServiceGroups";
import { sortServices } from "../utils/serviceSort";
import ServiceGroups from "../components/serviceHealth/ServiceGroups";

import ServiceHealthSummary from "../components/serviceHealth/ServiceHealthSummary";
import ServiceHealthToolbar from "../components/serviceHealth/ServiceHealthToolbar";
import ServiceList from "../components/serviceHealth/ServiceList";
import ServiceSkeleton from "../components/serviceHealth/ServiceSkeleton";
import EmptyState from "../components/serviceHealth/EmptyState";
import { formatTime } from "../utils/dateTime";

export default function ServiceHealth() {
  const [range, setRange] = useState("24h");
  const [sort, setSort] = useState("worst");
  const groups = useServiceGroups();
  const {
    services,
    summary,
    shownRange,
    loading,
    error,
    updatedAt,
    refresh,
  } = useServiceHealth(range);

  const refreshAll = () => {
    refresh();
    groups.refresh();
  };

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [typeFilter, setTypeFilter] = useState("All");

  const filteredServices = useMemo(() => {
    const normalizedSearch = search.trim().toLowerCase();

    return sortServices(services, sort).filter((service) => {
      const searchableText = [
        service.name,
        service.description,
        service.type,
      ].filter(Boolean).join(" ").toLowerCase();

      const matchesSearch = searchableText.includes(normalizedSearch);
      const matchesStatus =
        statusFilter === "All" || service.status === statusFilter;
      const matchesType =
        typeFilter === "All" || service.type === typeFilter;

      return matchesSearch && matchesStatus && matchesType;
    });
  }, [services, sort, search, statusFilter, typeFilter]);

  if (loading && services.length === 0) {
    return (
      <div className="space-y-6 text-white">
        <div>
          <h1 className="text-3xl font-bold">Service Health</h1>
          <p className="text-gray-400 mt-1">
            Current health of your monitors, application services and hosts.
          </p>
        </div>

        <div className="space-y-5">
          {[...Array(4)].map((_, index) => (
            <ServiceSkeleton key={index} />
          ))}
        </div>
      </div>
    );
  }

  if (error && services.length === 0) {
    return (
      <div className="space-y-4 text-white">
        <h1 className="text-3xl font-bold">Service Health</h1>
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-4 text-red-300">
          <p>Failed to load service health.</p>
          <button
            type="button"
            onClick={refresh}
            className="mt-3 text-sm font-semibold underline hover:text-white"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 text-white">
      <div>
        <h1 className="text-3xl font-bold">Service Health</h1>
        <p className="text-gray-400 mt-1">
          Current health of your monitors, application services and hosts.
        </p>
      </div>

      <ServiceHealthSummary summary={summary} />

      <ServiceHealthToolbar
        search={search}
        setSearch={setSearch}
        statusFilter={statusFilter}
        setStatusFilter={setStatusFilter}
        typeFilter={typeFilter}
        setTypeFilter={setTypeFilter}
        range={range}
        setRange={setRange}
        sort={sort}
        setSort={setSort}
        onRefresh={refreshAll}
      />

      {error && (
        <div
          role="status"
          className="rounded-lg border border-yellow-500/30 bg-yellow-500/10 px-4 py-3 text-sm text-yellow-200"
        >
          Could not refresh service health. Showing the last successful data.
        </div>
      )}

      {updatedAt && (
        <p className="text-xs text-gray-500">
          Last updated: {formatTime(updatedAt)}
        </p>
      )}

      {shownRange !== range && !error && (
        <p role="status" className="text-sm text-gray-400">
          Loading the selected time range…
        </p>
      )}

      <ServiceGroups
        {...groups}
        refresh={refreshAll}
        services={services.filter((service) => service.type !== "group")}
      />

      {loading && services.length === 0 ? (
        <div className="space-y-5">
          {[...Array(4)].map((_, index) => (
            <ServiceSkeleton key={index} />
          ))}
        </div>
      ) : filteredServices.length === 0 ? (
        services.length === 0 ? (
          <EmptyState
            title="Nothing to show yet"
            description="Add a monitor, register a host, or add the APM middleware to an app."
          />
        ) : (
          <EmptyState
            title="No matching services"
            description="Try changing your search or filters."
          />
        )
      ) : (
        <ServiceList services={filteredServices} range={shownRange} />
      )}
    </div>
  );
}
