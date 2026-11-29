import { useEffect, useState } from 'react'
import { apiFetch } from '../../utils/apiFetch'
import { API_BASE_URL } from '../../config/api'
import { DASHBOARD_METRIC_OPTIONS } from '../../config/metricNames'

const metricOptions = DASHBOARD_METRIC_OPTIONS

export default function AddWidgetModal({ hosts, onClose, onAdd }) {

  const [widgetType, setWidgetType] = useState('metric_chart')

  const [hostId, setHostId] = useState(hosts[0]?.id ?? '')
  const [metric, setMetric] = useState('cpu_usage')

  const [monitors, setMonitors] = useState([])
  const [monitorId, setMonitorId] = useState('')

  const [severity, setSeverity] = useState('ALL')

  // APM widget: optionally pinned to one service of the chosen host. The
  // loaded list is tagged with its host so a slow answer for a host that is
  // no longer selected is never offered.
  const [apmService, setApmService] = useState('')
  const [apmServices, setApmServices] = useState({ hostId: null, names: [] })

  useEffect(() => {

    const fetchMonitors = async () => {
      try {
        const res = await apiFetch(`${API_BASE_URL}/api/monitors`)
        const data = await res.json()
        setMonitors(data)
        if (data.length > 0) setMonitorId(data[0].id)
      } catch (err) {
        console.error('Failed to fetch monitors:', err)
      }
    }

    fetchMonitors()

  }, [])

  useEffect(() => {

    if (widgetType !== 'apm_summary' || !hostId) {
      return undefined
    }

    let ignore = false

    const fetchApmServices = async () => {
      try {
        // 7d so a service that has been quiet for a while can still be picked
        const res = await apiFetch(
          `${API_BASE_URL}/api/apm/services?host_id=${encodeURIComponent(hostId)}&range=7d`
        )

        if (!res.ok) throw new Error(`Request failed (${res.status})`)

        const body = await res.json()

        if (ignore) return

        const names = [...new Set(
          (Array.isArray(body.services) ? body.services : [])
            .map((service) => service.service_name)
            .filter(Boolean)
        )].sort((a, b) => a.localeCompare(b))

        setApmServices({ hostId: String(hostId), names })
      } catch (err) {
        console.error('Failed to fetch APM services:', err)

        if (!ignore) setApmServices({ hostId: String(hostId), names: [] })
      }
    }

    fetchApmServices()

    return () => { ignore = true }

  }, [widgetType, hostId])

  const apmServiceOptions =
    apmServices.hostId === String(hostId) ? apmServices.names : []

  const handleSubmit = (e) => {
    e.preventDefault()

    if (widgetType === 'metric_chart') {
      if (!hostId) return
      const metricLabel = metricOptions.find((m) => m.value === metric)?.label || metric
      const selectedHost = hosts.find((h) => h.id === Number(hostId))
      onAdd({
        type: 'metric_chart',
        config: { host_id: Number(hostId), metric },
        title: `${metricLabel} Â· ${selectedHost?.name || 'Host'}`
      })
    } else if (widgetType === 'monitor_status') {
      if (!monitorId) return
      const selectedMonitor = monitors.find((m) => m.id === Number(monitorId))
      onAdd({
        type: 'monitor_status',
        config: { monitor_id: Number(monitorId) },
        title: selectedMonitor?.name || 'Monitor'
      })
    } else if (widgetType === 'log_count') {
      onAdd({
        type: 'log_count',
        config: { severity },
        title: severity === 'ALL' ? 'All Logs' : `${severity} Logs`
      })
    } else if (widgetType === 'apm_summary') {
      if (!hostId) return
      const selectedHost = hosts.find((h) => h.id === Number(hostId))
      onAdd({
        type: 'apm_summary',
        config: {
          host_id: Number(hostId),
          ...(apmService ? { service: apmService } : {})
        },
        title: ['APM', selectedHost?.name || 'Host', apmService]
          .filter(Boolean)
          .join(' \u00b7 ')
      })
    }
  }

  const canSubmit =
    widgetType === 'metric_chart' ? !!hostId :
    widgetType === 'monitor_status' ? !!monitorId :
    widgetType === 'apm_summary' ? !!hostId :
    true // log_count has no required selection beyond severity, which always has a default

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50">
      <div className="bg-[#1a1a1a] border border-[#2a2a2a] rounded-xl p-6 w-full max-w-md">

        <h2 className="text-xl font-bold mb-4">Add Widget</h2>

        <form onSubmit={handleSubmit} className="space-y-4">

          <div>
            <label className="block text-sm text-gray-400 mb-1">Widget type</label>
            <select
              value={widgetType}
              onChange={(e) => setWidgetType(e.target.value)}
              className="
                w-full
                bg-[#0f0f0f]
                border border-[#2a2a2a]
                rounded-lg
                px-3 py-2
                text-sm
                outline-none
                focus:border-emerald-500
              "
            >
              <option value="metric_chart">Metric Chart</option>
              <option value="monitor_status">Monitor Status</option>
              <option value="log_count">Log Count</option>
              <option value="apm_summary">APM Summary</option>
            </select>
          </div>

          {(widgetType === 'metric_chart' || widgetType === 'apm_summary') && (
            <div>
              <label className="block text-sm text-gray-400 mb-1">Host</label>
              <select
                value={hostId}
                onChange={(e) => {
                  setHostId(e.target.value)
                  setApmService('')
                }}
                className="
                  w-full
                  bg-[#0f0f0f]
                  border border-[#2a2a2a]
                  rounded-lg
                  px-3 py-2
                  text-sm
                  outline-none
                  focus:border-emerald-500
                "
              >
                {hosts.map((host) => (
                  <option key={host.id} value={host.id}>
                    {host.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {widgetType === 'apm_summary' && (
            <div>
              <label className="block text-sm text-gray-400 mb-1">Service</label>
              <select
                value={apmService}
                onChange={(e) => setApmService(e.target.value)}
                className="
                  w-full
                  bg-[#0f0f0f]
                  border border-[#2a2a2a]
                  rounded-lg
                  px-3 py-2
                  text-sm
                  outline-none
                  focus:border-emerald-500
                "
              >
                <option value="">All services</option>
                {apmServiceOptions.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {widgetType === 'metric_chart' && (
            <div>
              <label className="block text-sm text-gray-400 mb-1">Metric</label>
              <select
                value={metric}
                onChange={(e) => setMetric(e.target.value)}
                className="
                  w-full
                  bg-[#0f0f0f]
                  border border-[#2a2a2a]
                  rounded-lg
                  px-3 py-2
                  text-sm
                  outline-none
                  focus:border-emerald-500
                "
              >
                {metricOptions.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {widgetType === 'monitor_status' && (
            <div>
              <label className="block text-sm text-gray-400 mb-1">Monitor</label>
              {monitors.length === 0 ? (
                <p className="text-xs text-gray-600">
                  No monitors found. Create one on the Uptime Monitoring page first.
                </p>
              ) : (
                <select
                  value={monitorId}
                  onChange={(e) => setMonitorId(e.target.value)}
                  className="
                    w-full
                    bg-[#0f0f0f]
                    border border-[#2a2a2a]
                    rounded-lg
                    px-3 py-2
                    text-sm
                    outline-none
                    focus:border-emerald-500
                  "
                >
                  {monitors.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          {widgetType === 'log_count' && (
            <div>
              <label className="block text-sm text-gray-400 mb-1">Severity</label>
              <select
                value={severity}
                onChange={(e) => setSeverity(e.target.value)}
                className="
                  w-full
                  bg-[#0f0f0f]
                  border border-[#2a2a2a]
                  rounded-lg
                  px-3 py-2
                  text-sm
                  outline-none
                  focus:border-emerald-500
                "
              >
                <option value="ALL">All Levels</option>
                <option value="ERROR">Error</option>
                <option value="WARN">Warning</option>
                <option value="INFO">Info</option>
              </select>
            </div>
          )}

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg text-sm text-gray-400 hover:text-white"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              className="
                px-4 py-2
                rounded-lg
                bg-emerald-600
                hover:bg-emerald-500
                disabled:opacity-50
                text-sm
                font-semibold
              "
            >
              Add Widget
            </button>
          </div>

        </form>
      </div>
    </div>
  )
}
