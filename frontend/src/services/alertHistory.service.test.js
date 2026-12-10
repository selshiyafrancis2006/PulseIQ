import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../utils/apiFetch', () => ({
  apiFetch: vi.fn()
}))

import { apiFetch } from '../utils/apiFetch'
import {
  fetchAlertFilterOptions,
  fetchAlertHistory,
  acknowledgeAlerts
} from './alertHistory.service'

function mockResponse(data, ok = true) {
  return {
    ok,
    json: vi.fn().mockResolvedValue(data)
  }
}

describe('alertHistory.service', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('sends kind, typed rule, and acknowledgement filters to the API', async () => {
    apiFetch.mockResolvedValue(mockResponse({
      alerts: [],
      total: 0
    }))

    await fetchAlertHistory({
      kind: 'process',
      rule: 'process:5',
      acknowledgement: 'unacknowledged'
    })

    const requestUrl = new URL(apiFetch.mock.calls[0][0], 'http://localhost')

    expect(requestUrl.searchParams.get('kind')).toBe('process')
    expect(requestUrl.searchParams.get('rule')).toBe('process:5')
    expect(requestUrl.searchParams.get('acknowledgement')).toBe('unacknowledged')
    expect(requestUrl.searchParams.get('limit')).toBe('20')
  })

  it('omits empty kind, rule, and acknowledgement filters', async () => {
    apiFetch.mockResolvedValue(mockResponse({
      alerts: [],
      total: 0
    }))

    await fetchAlertHistory()

    const requestUrl = new URL(apiFetch.mock.calls[0][0], 'http://localhost')

    expect(requestUrl.searchParams.has('kind')).toBe(false)
    expect(requestUrl.searchParams.has('rule')).toBe(false)
    expect(requestUrl.searchParams.has('acknowledgement')).toBe(false)
    expect(requestUrl.searchParams.get('range')).toBe('all')
    expect(requestUrl.searchParams.get('sort')).toBe('newest')
  })

  it('returns rule options from the filter-options endpoint', async () => {
    const rules = [
      { value: 'alert:12', label: 'CPU > 80' },
      { value: 'process:5', label: 'nginx CPU' }
    ]

    apiFetch.mockResolvedValue(mockResponse({
      hosts: [{ id: 1, name: 'Host 1' }],
      metrics: ['cpu_usage'],
      rules
    }))

    const result = await fetchAlertFilterOptions()

    expect(apiFetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/alerts/history/filters')
    )
    expect(result.rules).toEqual(rules)
    expect(result.hosts).toHaveLength(1)
    expect(result.metrics).toEqual(['cpu_usage'])
  })

  it('returns an empty rules array when the API omits or malforms rules', async () => {
    apiFetch.mockResolvedValue(mockResponse({
      hosts: [],
      metrics: [],
      rules: null
    }))

    await expect(fetchAlertFilterOptions()).resolves.toEqual({
      hosts: [],
      metrics: [],
      rules: []
    })
  })

  it('sends selected alert IDs to the bulk acknowledgement endpoint', async () => {
    apiFetch.mockResolvedValue(mockResponse({
      requestedCount: 2,
      acknowledgedCount: 2,
      skippedCount: 0,
      alerts: []
    }))

    await acknowledgeAlerts([1, 2])

    expect(apiFetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/alerts/acknowledge/bulk'),
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: [1, 2] })
      })
    )
  })

  it('throws an API error when bulk acknowledgement fails', async () => {
    apiFetch.mockResolvedValue(mockResponse({
      error: 'Bulk acknowledgement rejected'
    }, false))

    await expect(acknowledgeAlerts([1])).rejects.toThrow(
      'Bulk acknowledgement rejected'
    )
  })

  it('sends the search text to the history API', async () => {
    apiFetch.mockResolvedValue(mockResponse({ alerts: [], total: 0 }));

    await fetchAlertHistory({ search: '  cpu usage  ' });

    const requestUrl = new URL(apiFetch.mock.calls[0][0], 'http://localhost');
    expect(requestUrl.searchParams.get('search')).toBe('cpu usage');
  })
})
