import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { apiFetch } from '../../utils/apiFetch'
import ApmSummaryWidget from './ApmSummaryWidget'

vi.mock('../../utils/apiFetch', () => ({
  apiFetch: vi.fn(),
}))

const overview = {
  range: '6h',
  request_count: 40,
  p95_duration_ms: 240.5,
  error_count: 3,
  error_rate: 7.5,
}

const points = [
  { bucket: '2026-11-27T10:00:00Z', p95_duration_ms: 120 },
  { bucket: '2026-11-27T10:05:00Z', p95_duration_ms: null },
  { bucket: '2026-11-27T10:10:00Z', p95_duration_ms: 300 },
  { bucket: '2026-11-27T10:15:00Z', p95_duration_ms: 180 },
]

const ok = (body) => ({ ok: true, status: 200, json: async () => body })

// Answers each APM endpoint by URL.
const respond = ({ overviewBody = overview, pointsBody = points } = {}) =>
  (url) => {
    if (url.includes('/api/apm/traces/overview')) return Promise.resolve(ok(overviewBody))
    if (url.includes('/api/apm/traces/timeseries')) {
      return Promise.resolve(ok({ range: '6h', bucket_seconds: 300, points: pointsBody }))
    }
    return Promise.reject(new Error(`unexpected url ${url}`))
  }

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ApmSummaryWidget', () => {
  test('requests the dashboard time range and shows p95, error rate and requests', async () => {
    apiFetch.mockImplementation(respond())

    render(<ApmSummaryWidget hostId={3} timeRange="6h" />)

    await waitFor(() => expect(screen.getByText('240.5 ms')).toBeInTheDocument())

    expect(screen.getByText('7.5%')).toBeInTheDocument()
    expect(screen.getByText('40')).toBeInTheDocument()
    expect(screen.getByText('Last 6 hours')).toBeInTheDocument()

    const urls = apiFetch.mock.calls.map(([url]) => url)
    expect(urls).toHaveLength(2)

    for (const url of urls) {
      expect(url).toContain('host_id=3')
      expect(url).toContain('range=6h')
      expect(url).not.toContain('service=')
    }
  })

  test('draws a p95 sparkline from the time series', async () => {
    apiFetch.mockImplementation(respond())

    render(<ApmSummaryWidget hostId={3} timeRange="6h" />)

    const chart = await screen.findByRole('img', { name: 'p95 latency trend' })

    // 120 | gap | 300, 180: the empty bucket splits the line into a dot and a line
    expect(chart.querySelectorAll('polyline')).toHaveLength(1)
    expect(chart.querySelectorAll('circle')).toHaveLength(1)
  })

  test('says there is not enough data when the series has fewer than two points', async () => {
    apiFetch.mockImplementation(respond({ pointsBody: [points[0]] }))

    render(<ApmSummaryWidget hostId={3} timeRange="6h" />)

    expect(await screen.findByText('Not enough data for a trend yet')).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: 'p95 latency trend' })).not.toBeInTheDocument()
  })

  test('filters to the configured service and names it', async () => {
    apiFetch.mockImplementation(respond())

    render(<ApmSummaryWidget hostId={3} service="checkout-api" timeRange="6h" />)

    await waitFor(() => expect(screen.getByText('240.5 ms')).toBeInTheDocument())

    for (const [url] of apiFetch.mock.calls) {
      expect(url).toContain('service=checkout-api')
    }

    expect(screen.getByText(/checkout-api/)).toBeInTheDocument()
  })

  test('shows a dash instead of zero when there is no traffic', async () => {
    apiFetch.mockImplementation(respond({
      overviewBody: { ...overview, request_count: 0, p95_duration_ms: null, error_count: 0, error_rate: null },
      pointsBody: [],
    }))

    render(<ApmSummaryWidget hostId={3} timeRange="6h" />)

    await waitFor(() => expect(screen.getAllByText('\u2014')).toHaveLength(2))

    expect(screen.queryByText('0 ms')).not.toBeInTheDocument()
  })

  test('falls back to one hour for an unknown range', async () => {
    apiFetch.mockImplementation(respond())

    render(<ApmSummaryWidget hostId={3} timeRange="bogus" />)

    await waitFor(() => expect(apiFetch).toHaveBeenCalled())

    expect(apiFetch.mock.calls[0][0]).toContain('range=1h')
  })

  test('shows the server error instead of an empty state', async () => {
    apiFetch.mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ error: 'Failed to fetch APM overview' }),
    })

    render(<ApmSummaryWidget hostId={3} timeRange="1h" />)

    await waitFor(() =>
      expect(
        screen.getByText(/Failed to fetch APM overview/)
      ).toBeInTheDocument()
    )
  })

  test('shows a message instead of skeletons when no host is set', () => {
    render(<ApmSummaryWidget hostId={null} timeRange="1h" />)

    expect(screen.getByText('No host selected')).toBeInTheDocument()
    expect(apiFetch).not.toHaveBeenCalled()
  })
})
