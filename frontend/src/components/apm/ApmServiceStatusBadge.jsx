const STATUS_STYLES = {
  healthy: { label: 'Healthy', className: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' },
  degraded: { label: 'Degraded', className: 'bg-yellow-500/10 text-yellow-400 border-yellow-500/20' },
  critical: { label: 'Critical', className: 'bg-red-500/10 text-red-400 border-red-500/20' }
}

// healthy | degraded | critical, as classified by GET /api/apm/services
export default function ApmServiceStatusBadge({ status }) {

  const style = STATUS_STYLES[status] || STATUS_STYLES.healthy

  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${style.className}`}
    >
      {style.label}
    </span>
  )
}
