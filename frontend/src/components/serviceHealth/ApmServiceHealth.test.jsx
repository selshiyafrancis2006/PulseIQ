import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import api from '../../services/api'
import ApmServiceHealth from './ApmServiceHealth'

vi.mock('../../services/api', () => ({
  default: { get: vi.fn() }
}))

const services = [
  {
    host_id: 1, host_name: 'web-1', service_name: 'billing', status: 'critical',
    environments: ['production'], version: '3.0.0', throughput_rpm: 2.5,
    p95_duration_ms: 5200, error_count: 20, error_rate: 50, request_count: 40
  },
  {
    host_id: 2, host_name: 'web-2', service_name: 'billing', status: 'healthy',
    environments: [], version: null, throughput_rpm: 0.4,
    p95_duration_ms: 80, error_count: 0, error_rate: 0, request_count: 24
  }
]

const renderSection = () =>
  render(
    <MemoryRouter>
      <ApmServiceHealth />
    </MemoryRouter>
  )

beforeEach(() => {
  api.get.mockReset()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ApmServiceHealth', () => {
  test('shows each service with its status, p95 and error rate across hosts', async () => {
    api.get.mockResolvedValue({ data: { range: '1h', services } })

    renderSection()

    expect(await screen.findByText('Critical')).toBeInTheDocument()
    expect(screen.getByText('Healthy')).toBeInTheDocument()

    // same service name on two hosts stays two cards
    expect(screen.getAllByRole('heading', { name: 'billing' })).toHaveLength(2)
    expect(screen.getByText('web-1 · production · v3.0.0')).toBeInTheDocument()
    expect(screen.getByText('5,200 ms')).toBeInTheDocument()
    expect(screen.getByText('50%')).toBeInTheDocument()

    expect(api.get.mock.calls[0][0]).toBe('/apm/services')
    expect(api.get.mock.calls[0][1].params).toEqual({ range: '1h' })
  })

  test('explains how to get data when no service has reported', async () => {
    api.get.mockResolvedValue({ data: { range: '1h', services: [] } })

    renderSection()

    expect(await screen.findByText(/No services have reported requests/)).toBeInTheDocument()
  })

  test('shows the error with a retry that loads the data', async () => {
    api.get
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue({ data: { range: '1h', services } })

    renderSection()

    expect(await screen.findByText(/Couldn't load APM services: boom/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    expect(await screen.findByText('Critical')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText(/Couldn't load/)).not.toBeInTheDocument())
  })

  test('treats an unexpected response as an error, not an empty list', async () => {
    api.get.mockResolvedValue({ data: {} })

    renderSection()

    expect(await screen.findByText(/Couldn't load APM services/)).toBeInTheDocument()
  })
})
