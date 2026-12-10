import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import api from '../services/api'
import useHosts from '../hooks/useHosts'
import Apm from './Apm'

vi.mock('../services/api', () => ({
  default: { get: vi.fn() }
}))

vi.mock('../hooks/useHosts', () => ({
  default: vi.fn()
}))

// Canvas is unavailable in jsdom; expose the chart data instead.
vi.mock('react-chartjs-2', () => ({
  Line: ({ data }) => (
    <div data-testid="line-chart" data-chart={JSON.stringify(data)} />
  )
}))

const stats = (overrides = {}) => ({
  request_count: 101,
  avg_duration_ms: 50,
  max_duration_ms: 100,
  p50_duration_ms: 50,
  p95_duration_ms: 95,
  p99_duration_ms: 99,
  error_count: 4,
  client_error_count: 6,
  error_rate: 3.96,
  ...overrides
})

const series = [
  { bucket: '2026-11-26T10:00:00Z', ...stats({ request_count: 0, p50_duration_ms: null, p95_duration_ms: null, p99_duration_ms: null, error_rate: null, error_count: 0 }), throughput_rpm: 0 },
  { bucket: '2026-11-26T10:01:00Z', ...stats(), throughput_rpm: 101 }
]

// Builds an api.get implementation that answers every APM endpoint
const respond = ({ summary, overview, points, services } = {}) => (url) => {
  const body = {
    '/apm/services': { range: '1h', services: services ?? [] },
    '/apm/traces/summary': summary ?? [{ method: 'GET', route: '/orders', ...stats() }],
    '/apm/traces/overview': overview ?? { range: '1h', ...stats(), throughput_rpm: 1.7 },
    '/apm/traces/timeseries': { range: '1h', bucket_seconds: 60, points: points ?? series },
    '/apm/traces': {
      items: [
        { id: 1, method: 'GET', route: '/orders', status_code: 200, duration_ms: 12, timestamp: new Date().toISOString() }
      ],
      page: 1,
      page_size: 25,
      total: 1,
      total_pages: 1
    },
    '/apm/routes/detail': {
      range: '1h',
      bucket_seconds: 60,
      method: 'GET',
      route: '/orders',
      ...stats(),
      throughput_rpm: 1.7,
      status_codes: [
        { status_code: 200, request_count: 91 },
        { status_code: 500, request_count: 4 }
      ],
      points: series
    }
  }[url]

  return Promise.resolve({ data: body })
}

// In the Routes table a route is a button; in the requests table it is plain
// text, so the button is unambiguous.
const findRoutesRow = async (route = '/orders') =>
  (await screen.findByRole('button', { name: route })).closest('tr')

const callsTo = (url) => api.get.mock.calls.filter(([called]) => called === url)

function renderApm(url = '/apm') {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Apm />
    </MemoryRouter>
  )
}

beforeEach(() => {
  api.get.mockReset()
  useHosts.mockReturnValue({
    hosts: [{ id: 1, name: 'web-1' }],
    selectedHostId: 1,
    setSelectedHostId: vi.fn()
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Apm page', () => {
  test('restores host and service from a shared alert URL', async () => {
    const setSelectedHostId = vi.fn()
    useHosts.mockReturnValue({
      hosts: [{ id: 1, name: 'web-1' }, { id: 2, name: 'web-2' }],
      selectedHostId: 2,
      setSelectedHostId
    })
    api.get.mockImplementation(respond({ services: [{ service_name: 'billing' }] }))

    renderApm('/apm?host=2&service=billing')

    await waitFor(() => {
      expect(callsTo('/apm/traces/summary').some(([, config]) =>
        config.params.host_id === 2 && config.params.service === 'billing'
      )).toBe(true)
    })

    expect(await screen.findByRole('combobox', { name: 'Service' })).toHaveValue('billing')
  })

  test('requests every endpoint with the default 1h range', async () => {
    api.get.mockImplementation(respond())

    renderApm()

    await findRoutesRow()

    for (const url of ['/apm/traces/summary', '/apm/traces/overview', '/apm/traces/timeseries']) {
      expect(callsTo(url)[0][1].params).toEqual({ host_id: 1, range: '1h' })
    }
  })

  test('shows percentiles and a 5xx-based error rate per route and overall', async () => {
    api.get.mockImplementation(respond())

    renderApm()

    const row = await findRoutesRow()

    expect(within(row).getByText('50 ms')).toBeInTheDocument()
    expect(within(row).getByText('95 ms')).toBeInTheDocument()
    expect(within(row).getByText('99 ms')).toBeInTheDocument()
    expect(within(row).getByText(/3\.96%/)).toBeInTheDocument()
    expect(within(row).getByText('(4 5xx)')).toBeInTheDocument()

    expect(screen.getByText('1.7 req/min')).toBeInTheDocument()
    expect(screen.getByText('4 server errors (5xx)')).toBeInTheDocument()
  })

  test('draws latency, throughput and error-rate charts, leaving gaps for empty buckets', async () => {
    api.get.mockImplementation(respond())

    renderApm()

    await findRoutesRow()

    const charts = screen.getAllByTestId('line-chart').map((el) => JSON.parse(el.dataset.chart))

    expect(charts).toHaveLength(3)

    const [latency, throughput, errorRate] = charts
    expect(latency.datasets.map((d) => d.label)).toEqual(['p50', 'p95', 'p99'])
    // empty bucket first, then real values: null must stay null, not 0
    expect(latency.datasets[1].data).toEqual([null, 95])
    expect(throughput.datasets[0].data).toEqual([0, 101])
    expect(errorRate.datasets[0].data).toEqual([null, 3.96])
  })

  test('re-requests with the chosen range and updates the heading', async () => {
    api.get.mockImplementation(respond())

    renderApm()

    await findRoutesRow()

    fireEvent.click(screen.getByRole('button', { name: '6h' }))

    await waitFor(() =>
      expect(callsTo('/apm/traces/summary').some(([, config]) => config.params.range === '6h')).toBe(true)
    )

    expect(screen.getByText(/over the last 6 hours/)).toBeInTheDocument()
  })

  test('ignores a slow response for a range that is no longer selected', async () => {
    let releaseSlow
    const slow = new Promise((resolve) => { releaseSlow = resolve })

    api.get.mockImplementation((url, config) => {
      if (url === '/apm/traces/summary' && config.params.range === '1h') {
        return slow
      }

      if (url === '/apm/traces/summary') {
        return Promise.resolve({ data: [{ method: 'GET', route: '/six-hour-route', ...stats() }] })
      }

      return respond()(url, config)
    })

    renderApm()

    // switch away while the 1h summary is still in flight
    fireEvent.click(screen.getByRole('button', { name: '6h' }))

    await screen.findByRole('button', { name: '/six-hour-route' })

    releaseSlow({ data: [{ method: 'GET', route: '/one-hour-route', ...stats() }] })

    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(screen.queryByRole('button', { name: '/one-hour-route' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '/six-hour-route' })).toBeInTheDocument()
  })

  test('shows an empty state naming the range when there is no traffic', async () => {
    api.get.mockImplementation(respond({
      summary: [],
      overview: { range: '1h', ...stats({ request_count: 0, error_count: 0, error_rate: null, p50_duration_ms: null, p95_duration_ms: null, p99_duration_ms: null }), throughput_rpm: 0 },
      points: []
    }))

    renderApm()

    expect(await screen.findByText(/No requests recorded for this host in the last hour/)).toBeInTheDocument()
    expect(screen.queryByTestId('line-chart')).not.toBeInTheDocument()
  })

  test('opens a route drill-down and returns to the route list', async () => {
    api.get.mockImplementation(respond())

    renderApm()

    fireEvent.click(await screen.findByRole('button', { name: '/orders' }))

    // drill-down heading, status breakdown and a way back
    expect(await screen.findByRole('button', { name: 'â† All routes' })).toBeInTheDocument()
    expect(await screen.findByText('Status codes')).toBeInTheDocument()
    expect(screen.getByText('91')).toBeInTheDocument()

    expect(callsTo('/apm/routes/detail')[0][1].params).toEqual({
      host_id: 1,
      method: 'GET',
      route: '/orders',
      range: '1h'
    })

    // its request list is pinned to this route
    await waitFor(() =>
      expect(
        callsTo('/apm/traces').some(([, config]) =>
          config.params.method === 'GET' && config.params.route === '/orders'
        )
      ).toBe(true)
    )

    fireEvent.click(screen.getByRole('button', { name: 'â† All routes' }))

    expect(await screen.findByRole('button', { name: '/orders' })).toBeInTheDocument()
    expect(screen.queryByText('Status codes')).not.toBeInTheDocument()
  })

  test('closes the drill-down when the host changes', async () => {
    api.get.mockImplementation(respond())

    const { rerender } = renderApm()

    fireEvent.click(await screen.findByRole('button', { name: '/orders' }))
    await screen.findByRole('button', { name: 'â† All routes' })

    useHosts.mockReturnValue({
      hosts: [{ id: 1, name: 'web-1' }, { id: 2, name: 'web-2' }],
      selectedHostId: 2,
      setSelectedHostId: vi.fn()
    })

    rerender(<MemoryRouter><Apm /></MemoryRouter>)

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'â† All routes' })).not.toBeInTheDocument()
    )
  })

  test('shows an error message when the first load fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    api.get.mockRejectedValue(new Error('boom'))

    renderApm()

    expect(await screen.findByText(/Couldn't load APM data/)).toBeInTheDocument()
  })
})

describe('Apm page services', () => {
  const services = [
    {
      host_id: 1, host_name: 'web-1', service_name: 'billing', status: 'critical',
      environments: ['production'], version: '3.0.0', throughput_rpm: 2.5,
      p95_duration_ms: 900, error_count: 20, error_rate: 50, request_count: 40
    },
    {
      host_id: 1, host_name: 'web-1', service_name: 'orders', status: 'healthy',
      environments: ['production', 'staging'], version: '1.4.2', throughput_rpm: 1.1,
      p95_duration_ms: 95, error_count: 0, error_rate: 0, request_count: 100
    }
  ]

  test('lists the host services with health, environment and version', async () => {
    api.get.mockImplementation(respond({ services }))

    renderApm()

    const billing = (await screen.findByRole('button', { name: 'billing' })).closest('tr')

    expect(within(billing).getByText('Critical')).toBeInTheDocument()
    expect(within(billing).getByText('3.0.0')).toBeInTheDocument()

    const orders = screen.getByRole('button', { name: 'orders' }).closest('tr')

    expect(within(orders).getByText('Healthy')).toBeInTheDocument()
    expect(within(orders).getByText('production, staging')).toBeInTheDocument()

    expect(callsTo('/apm/services')[0][1].params).toEqual({ host_id: 1, range: '1h' })

    // nothing is filtered until a service is chosen
    expect(callsTo('/apm/traces/summary')[0][1].params).toEqual({ host_id: 1, range: '1h' })
  })

  test('choosing a service filters every APM request to it', async () => {
    api.get.mockImplementation(respond({ services }))

    renderApm()

    fireEvent.change(await screen.findByRole('combobox', { name: 'Service' }), {
      target: { value: 'billing' }
    })

    await waitFor(() => {
      for (const url of ['/apm/traces/summary', '/apm/traces/overview', '/apm/traces/timeseries', '/apm/traces']) {
        expect(
          callsTo(url).some(([, config]) => config.params.service === 'billing')
        ).toBe(true)
      }
    })

    // the services list itself stays unfiltered so the choice can be changed
    expect(callsTo('/apm/services').every(([, config]) => !('service' in config.params))).toBe(true)

    expect(screen.getByRole('button', { name: 'billing' })).toHaveAttribute('aria-pressed', 'true')
  })

  test('clicking the selected service in the table clears the filter', async () => {
    api.get.mockImplementation(respond({ services }))

    renderApm()

    fireEvent.click(await screen.findByRole('button', { name: 'orders' }))

    await waitFor(() =>
      expect(callsTo('/apm/traces/summary').some(([, c]) => c.params.service === 'orders')).toBe(true)
    )

    const callsBefore = callsTo('/apm/traces/summary').length

    fireEvent.click(screen.getByRole('button', { name: 'orders' }))

    expect(await screen.findByRole('combobox', { name: 'Service' })).toHaveValue('')

    await waitFor(() => {
      const calls = callsTo('/apm/traces/summary')

      expect(calls.length).toBeGreaterThan(callsBefore)
      expect('service' in calls[calls.length - 1][1].params).toBe(false)
    })
  })

  test('the service filter is scoped to the route drill-down', async () => {
    api.get.mockImplementation(respond({ services }))

    renderApm()

    fireEvent.click(await screen.findByRole('button', { name: 'billing' }))
    fireEvent.click(await screen.findByRole('button', { name: '/orders' }))

    await waitFor(() =>
      expect(callsTo('/apm/routes/detail')[0][1].params).toEqual({
        host_id: 1,
        method: 'GET',
        route: '/orders',
        range: '1h',
        service: 'billing'
      })
    )
  })

  test('switching host clears the chosen service', async () => {
    api.get.mockImplementation(respond({ services }))

    const { rerender } = renderApm()

    fireEvent.click(await screen.findByRole('button', { name: 'billing' }))

    await waitFor(() =>
      expect(callsTo('/apm/traces/summary').some(([, c]) => c.params.service === 'billing')).toBe(true)
    )

    useHosts.mockReturnValue({
      hosts: [{ id: 1, name: 'web-1' }, { id: 2, name: 'web-2' }],
      selectedHostId: 2,
      setSelectedHostId: vi.fn()
    })

    rerender(<MemoryRouter><Apm /></MemoryRouter>)

    await waitFor(() => {
      const hostTwoCalls = callsTo('/apm/traces/summary').filter(([, c]) => c.params.host_id === 2)

      expect(hostTwoCalls.length).toBeGreaterThan(0)
      expect(hostTwoCalls.every(([, c]) => !('service' in c.params))).toBe(true)
    })
  })

  test('still shows the routes when the services request fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})

    api.get.mockImplementation((url, config) =>
      url === '/apm/services'
        ? Promise.reject(new Error('boom'))
        : respond()(url, config)
    )

    renderApm()

    expect(await findRoutesRow()).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Service' })).not.toBeInTheDocument()
  })

  test('shows no selector or services table for a host without services', async () => {
    api.get.mockImplementation(respond())

    renderApm()

    await findRoutesRow()

    expect(screen.queryByRole('combobox', { name: 'Service' })).not.toBeInTheDocument()
    expect(screen.queryByText('Services')).not.toBeInTheDocument()
  })
})
