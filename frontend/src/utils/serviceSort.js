const ORDER = ["Down", "Degraded", "No data", "Maintenance", "Healthy"];

// "worst" orders by status, then lowest uptime, then name.
export function sortServices(services, sort) {
  return [...services].sort((a, b) => {
    if (sort === "worst") {
      const byStatus = ORDER.indexOf(a.status) - ORDER.indexOf(b.status);
      if (byStatus) return byStatus;

      const byUptime = (a.uptime_percent ?? 101) - (b.uptime_percent ?? 101);
      if (byUptime) return byUptime;
    }

    return a.name.localeCompare(b.name);
  });
}
