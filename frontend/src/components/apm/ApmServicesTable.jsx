import ApmServiceStatusBadge from './ApmServiceStatusBadge'
import { formatMs, formatPercent, formatThroughput } from '../../utils/apm'

// Per-service overview for one host: health, version and the headline
// numbers. Clicking a service filters the whole APM page to it.
export default function ApmServicesTable({ services, selectedService, onSelect }) {

  if (!services || services.length === 0) {
    return null
  }

  return (
    <div className="bg-[#1a1a1a] border border-[#2a2a2a] rounded-xl overflow-hidden">

      <h2 className="px-5 py-4 text-lg font-semibold border-b border-[#2a2a2a]">
        Services
      </h2>

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-[#2a2a2a] text-left text-gray-500 uppercase text-xs tracking-widest">
              <th className="px-5 py-3">Service</th>
              <th className="px-5 py-3">Health</th>
              <th className="px-5 py-3">Environment</th>
              <th className="px-5 py-3">Version</th>
              <th className="px-5 py-3">Throughput</th>
              <th className="px-5 py-3">p95</th>
              <th className="px-5 py-3">Error rate</th>
            </tr>
          </thead>
          <tbody>
            {services.map((service) => {

              const selected = service.service_name === selectedService

              return (
                <tr
                  key={service.service_name}
                  className={`border-b border-[#2a2a2a] last:border-0 ${selected ? 'bg-[#222]' : ''}`}
                >
                  <td className="px-5 py-4 font-medium">
                    <button
                      type="button"
                      aria-pressed={selected}
                      title={selected ? 'Show all services' : 'Show only this service'}
                      onClick={() => onSelect(selected ? '' : service.service_name)}
                      className="text-left hover:underline"
                    >
                      {service.service_name}
                    </button>
                  </td>
                  <td className="px-5 py-4"><ApmServiceStatusBadge status={service.status} /></td>
                  <td className="px-5 py-4 text-gray-400">
                    {service.environments && service.environments.length > 0
                      ? service.environments.join(', ')
                      : '-'}
                  </td>
                  <td className="px-5 py-4 font-mono text-xs text-gray-400">{service.version || '-'}</td>
                  <td className="px-5 py-4 text-gray-400">{formatThroughput(service.throughput_rpm)}</td>
                  <td className="px-5 py-4">{formatMs(service.p95_duration_ms)}</td>
                  <td className={`px-5 py-4 ${Number(service.error_count) > 0 ? 'text-red-400' : 'text-gray-500'}`}>
                    {formatPercent(service.error_rate)}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

    </div>
  )
}
