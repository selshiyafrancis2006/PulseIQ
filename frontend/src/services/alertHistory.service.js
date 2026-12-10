import { apiFetch } from '../utils/apiFetch'
import { API_BASE_URL } from '../config/api'

export const HISTORY_PAGE_SIZE = 20

// The query string shared by the list and the CSV export.
function historyParams({
  host = '',
  metric = '',
  status = '',
  severity = '',
  range = 'all',
  from = '',
  to = '',
  sort = 'newest',
  kind = '',
  rule = '',
  acknowledgement = '',
  search = ''
}) {
  const params = new URLSearchParams()

  params.set('range', range)
  params.set('sort', sort)

  if (host) params.set('host_id', host)
  if (metric) params.set('metric', metric)
  if (status) params.set('status', status)
  if (severity) params.set('severity', severity)
  if (kind) params.set('kind', kind)
  if (rule) params.set('rule', rule)
  if (acknowledgement) params.set('acknowledgement', acknowledgement)
  if (search.trim()) params.set('search', search.trim())

  if (range === 'custom') {
    if (from) {
      const fromDate = new Date(from)
      if (Number.isFinite(fromDate.getTime())) {
        params.set('from', fromDate.toISOString())
      }
    }

    if (to) {
      const toDate = new Date(to)
      if (Number.isFinite(toDate.getTime())) {
        params.set('to', toDate.toISOString())
      }
    }
  }

  return params
}

// Loads one page of Alert History. Throws an Error with a readable message
// when the request fails or the response is not what the page expects.
export async function fetchAlertHistory({ cursor = null, ...filters } = {}) {
  const params = historyParams(filters)
  params.set('limit', String(HISTORY_PAGE_SIZE))
  if (cursor) params.set('cursor', cursor)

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
    nextCursor: data.next_cursor ?? null,
    version: data.version ?? null,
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
    metrics: Array.isArray(data?.metrics) ? data.metrics : [],
    rules: Array.isArray(data?.rules) ? data.rules : []
  }
}

// Changes whenever an alert is triggered, escalated, acknowledged or resolved.
// Much cheaper than loading the list again.
export async function fetchAlertHistoryVersion() {
  const res = await apiFetch(`${API_BASE_URL}/api/alerts/history/version`)
  const data = await res.json().catch(() => null)

  if (!res.ok || !data?.version) {
    throw new Error(data?.error || 'Could not check for new alerts.')
  }

  return data.version
}

// The request options of an acknowledgement. The note is only sent when given.
const jsonPost = (body) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
})

export async function acknowledgeAlert(alertId, note = '') {
  const res = await apiFetch(
    `${API_BASE_URL}/api/alerts/${alertId}/acknowledge`,
    note ? jsonPost({ note }) : { method: 'POST' }
  )

  if (!res.ok) {
    throw new Error('Failed to acknowledge alert')
  }

  return res.json()
}

export async function acknowledgeAlerts(ids, note = '') {
  const res = await apiFetch(
    `${API_BASE_URL}/api/alerts/acknowledge/bulk`,
    jsonPost(note ? { ids, note } : { ids })
  )
  const data = await res.json().catch(() => null)

  if (!res.ok) {
    throw new Error(data?.error || data?.message || 'Could not acknowledge the selected alerts.')
  }

  return data
}

// Returns the ids that are unacknowledged again.
export async function unacknowledgeAlerts(ids) {
  const res = await apiFetch(
    `${API_BASE_URL}/api/alerts/acknowledge/undo`,
    jsonPost({ ids })
  )
  const data = await res.json().catch(() => null)

  if (!res.ok || !Array.isArray(data?.ids)) {
    throw new Error(data?.error || 'Could not undo the acknowledgement.')
  }

  return data.ids
}

export async function fetchAlertDetails(alertId) {
  const [detailsRes, eventsRes] = await Promise.all([
    apiFetch(`${API_BASE_URL}/api/alerts/${alertId}/details`),
    apiFetch(`${API_BASE_URL}/api/alerts/${alertId}/events`)
  ])
  const details = await detailsRes.json().catch(() => null)
  const timeline = await eventsRes.json().catch(() => null)

  if (!detailsRes.ok || !eventsRes.ok || !details || !timeline) {
    throw new Error(details?.error || timeline?.error || 'Could not load the alert details.')
  }

  return { ...details, events: timeline.events ?? [] }
}

export async function exportAlertHistory(filters) {
  const res = await apiFetch(
    `${API_BASE_URL}/api/alerts/history/export?${historyParams(filters)}`
  )

  if (!res.ok) {
    const data = await res.json().catch(() => null)
    throw new Error(data?.error || data?.message || 'Could not export the alerts.')
  }

  return {
    blob: await res.blob(),
    truncated: res.headers.get('X-Export-Truncated') === 'true'
  }
}
