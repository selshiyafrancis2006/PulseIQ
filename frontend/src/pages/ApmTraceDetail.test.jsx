import { beforeEach, describe, expect, test, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import api from '../services/api'
import ApmTraceDetail from './ApmTraceDetail'

vi.mock('../services/api', () => ({
  default: { get: vi.fn() }
}))

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736'

const detail = (overrides = {}) => ({
  trace_id: TRACE_ID,
  has_spans: true,
  trace: {
    id: 7,
    method: 'GET',
    route: '/orders/:id',
    status_code: 500,
    duration_ms: 120,
    timestamp: '2026-11-29T10:00:00.000Z'
  },
  spans: [
    { span_id: 'a'.repeat(16), parent_id: null, kind: 'http', name: 'GET /orders/:id', duration_ms: 120, start_offset_ms: 0, status: 'error' },
    { span_id: 'b'.repeat(16), parent_id: 'a'.repeat(16), kind: 'db', name: 'SELECT * FROM orders WHERE id = ?', duration_ms: 15, start_offset_ms: 10, status: 'ok' },
    { span_id: 'c'.repeat(16), parent_id: 'a'.repeat(16), kind: 'outbound', name: 'GET payments/charge', duration_ms: 60, start_offset_ms: 50, status: 'ok' }
  ],
  errors: [
    { error_class: 'TypeError', message: 'cannot read x', stack: 'TypeError: cannot read x\n    at charge (payments.js:1:1)' }
  ],
  ...overrides
})

const renderAt = (path) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/apm/traces/:ref" element={<ApmTraceDetail />} />
        <Route path="/apm" element={<p>APM home</p>} />
      </Routes>
    </MemoryRouter>
  )

beforeEach(() => {
  api.get.mockReset()
})

describe('ApmTraceDetail', () => {
  test('renders the waterfall rows in tree order with exceptions', async () => {
    api.get.mockResolvedValue({ data: detail() })

    renderAt(`/apm/traces/${TRACE_ID}?host_id=3`)

    await waitFor(() => expect(screen.getAllByTestId('span-row')).toHaveLength(3))

    expect(api.get).toHaveBeenCalledWith(`/apm/traces/${TRACE_ID}`, {
      params: { host_id: '3' }
    })

    const names = screen.getAllByTestId('span-row').map((row) => row.textContent)
    expect(names[0]).toContain('GET /orders/:id')
    expect(names[1]).toContain('SELECT * FROM orders')
    expect(names[2]).toContain('payments/charge')

    expect(screen.getByText('Exceptions')).toBeInTheDocument()
    expect(screen.getByText('TypeError')).toBeInTheDocument()
  })

  test('explains when span detail was sampled out', async () => {
    api.get.mockResolvedValue({
      data: detail({ has_spans: false, spans: [], errors: [] })
    })

    renderAt('/apm/traces/7?host_id=3')

    expect(await screen.findByText(/No span detail was kept/)).toBeInTheDocument()
    expect(screen.queryByTestId('span-row')).not.toBeInTheDocument()
  })

  test('shows an error with a working retry button', async () => {
    api.get.mockRejectedValueOnce({ response: { status: 500 } })
    api.get.mockResolvedValueOnce({ data: detail() })

    renderAt(`/apm/traces/${TRACE_ID}?host_id=3`)

    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load this trace.')

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await waitFor(() => expect(screen.getAllByTestId('span-row')).toHaveLength(3))
    expect(api.get).toHaveBeenCalledTimes(2)
  })

  test('404 explains the trace may have expired', async () => {
    api.get.mockRejectedValue({ response: { status: 404 } })

    renderAt(`/apm/traces/${TRACE_ID}?host_id=3`)

    expect(await screen.findByRole('alert')).toHaveTextContent('Trace not found')
  })

  test('a link without host_id does not call the API', async () => {
    renderAt(`/apm/traces/${TRACE_ID}`)

    expect(await screen.findByRole('alert')).toHaveTextContent('missing its host')
    expect(api.get).not.toHaveBeenCalled()
  })
})
