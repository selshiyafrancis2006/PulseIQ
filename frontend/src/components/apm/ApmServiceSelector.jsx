// Picks which service the APM page is filtered to. "All services" is the
// empty value. Renders nothing until the host has reported at least one
// service, so a host that only ever uses its default service has no extra
// control to look at.
export default function ApmServiceSelector({ services, value, onChange }) {

  const names = [...new Set(
    services.map((service) => service.service_name).filter(Boolean)
  )].sort((a, b) => a.localeCompare(b))

  // Keep the current choice selectable even when it has no traffic in the
  // chosen range, so the control never silently jumps to "All services".
  if (value && !names.includes(value)) {
    names.unshift(value)
  }

  if (names.length === 0) {
    return null
  }

  return (
    <select
      aria-label="Service"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="
        rounded-lg border border-[#2a2a2a] bg-[#1a1a1a]
        px-3 py-2 text-sm text-white
        focus:outline-none focus:border-gray-500
      "
    >
      <option value="">All services</option>
      {names.map((name) => (
        <option key={name} value={name}>{name}</option>
      ))}
    </select>
  )
}
