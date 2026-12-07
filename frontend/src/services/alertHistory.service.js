import { apiFetch } from '../utils/apiFetch'
import { API_BASE_URL } from '../config/api'

export const HISTORY_PAGE_SIZE = 20

// Loads one page of Alert History. Throws an Error with a readable message
// when the request fails or the response is not what the page expects.
export async function fetchAlertHistory({
  host = '',
  metric = '',
  status = '',
  severity = '',
  page = 0
} = {}) {
  const params = new URLSearchParams()

  params.set('limit', String(HISTORY_PAGE_SIZE))
  params.set('offset', String(page * HISTORY_PAGE_SIZE))

  if (host) params.set('host_id', host)
  if (metric) params.set('metric', metric)
  if (status) params.set('status', status)
  if (severity) params.set('severity', severity)

  const res = await apiFetch(`${API_BASE_URL}/api/alerts/history?${params}`)
  const data = await res.json().catch(() => null)

  if (!res.ok) {
    throw new Error(data?.error || 'Could not load alerts.')
  }

  if (!data || !Array.isArray(data.alerts)) {
    throw new Error('The server sent an unexpected response.')
  }

  return {
    alerts: data.alerts,
    total: Number(data.total) || 0,
    counts: {
      total: 0,
      active: 0,
      resolved: 0,
      warning: 0,
      critical: 0,
      ...(data.counts || {})
    }
  }
}

// The hosts and metrics that have alerts, for the filter menus. Loaded once
// per page visit; the list itself is what gets refreshed.
export async function fetchAlertFilterOptions() {
  const res = await apiFetch(`${API_BASE_URL}/api/alerts/history/filters`)
  const data = await res.json().catch(() => null)

  if (!res.ok) {
    throw new Error(data?.error || 'Could not load the filter options.')
  }

  return {
    hosts: Array.isArray(data?.hosts) ? data.hosts : [],
    metrics: Array.isArray(data?.metrics) ? data.metrics : []
  }
}
