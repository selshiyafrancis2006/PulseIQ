import { formatWindowDate } from '../../utils/maintenance';

export default function MaintenanceBadge({ monitor }) {
  if (!monitor?.in_maintenance) return null;

  return (
    <span
      title={
        monitor.maintenance_ends_at
          ? `Until ${formatWindowDate(monitor.maintenance_ends_at)}`
          : undefined
      }
      className="inline-flex rounded-full border border-sky-800 bg-sky-950/40 px-3 py-1 text-xs font-semibold text-sky-300"
    >
      In maintenance
    </span>
  );
}
