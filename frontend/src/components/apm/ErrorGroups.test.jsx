import { beforeEach, describe, expect, test, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import api from '../../services/api'
import ErrorGroups from './ErrorGroups'

vi.mock('../../services/api', () => ({
  default: { get: vi.fn() }
}))

const group = (overrides = {}) => ({
  fingerprint: 'f1',
  error_class: 'TypeError',
  message: 'cannot read x',
  stack: 'TypeError: cannot read x\n    at charge (payments.js:1:1)',
  method: 'POST',
  route: '/checkout',
  count: 4,
  first_seen: '2026-11-28T10:00:00.000Z',
  last_seen: '2026-11-29T10:00:00.000Z',
  last_trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
  ...overrides
})

const renderGroups = (hostId = 1) =>
  render(
    <MemoryRouter>
      <ErrorGroups hostId={hostId} />
    </MemoryRouter>
  )

beforeEach(() => {
  api.get.mockReset()
})

describe('ErrorGroups', () => {
  test('lists grouped errors with count and a link to the latest trace', async () => {
    api.get.mockResolvedValue({ data: [group()] })

    renderGroups()

    expect(await screen.findByText('TypeError')).toBeInTheDocument()
    expect(screen.getByText('4')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Latest trace' })).toHaveAttribute(
      'href',
      '/apm/traces/4bf92f3577b34da6a3ce929d0e0e4736?host_id=1'
    )
    expect(api.get).toHaveBeenCalledWith('/apm/errors', {
      params: { host_id: 1, range: '24h' }
    })
  })

  test('expands a group to show its stack', async () => {
    api.get.mockResolvedValue({ data: [group()] })

    renderGroups()

    fireEvent.click(await screen.findByRole('button', { name: /TypeError/ }))

    expect(screen.getByText(/at charge/)).toBeInTheDocument()
  })

  test('changing the range refetches', async () => {
    api.get.mockResolvedValue({ data: [] })

    renderGroups()

    await screen.findByText(/No exceptions captured/)

    fireEvent.change(screen.getByLabelText('Error range'), { target: { value: '7d' } })

    await waitFor(() =>
      expect(api.get).toHaveBeenLastCalledWith('/apm/errors', {
        params: { host_id: 1, range: '7d' }
      })
    )
  })

  test('shows an error state with retry, and resets rows when the host changes', async () => {
    api.get.mockRejectedValueOnce(new Error('boom'))
    api.get.mockResolvedValueOnce({ data: [group()] })

    const { rerender } = renderGroups(1)

    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load errors.')

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('TypeError')).toBeInTheDocument()

    // Switching host clears the old rows while the new request is pending.
    api.get.mockReturnValue(new Promise(() => {}))
    rerender(
      <MemoryRouter>
        <ErrorGroups hostId={2} />
      </MemoryRouter>
    )

    await waitFor(() => expect(screen.queryByText('TypeError')).not.toBeInTheDocument())
    expect(screen.getByText('Loading...')).toBeInTheDocument()
  })
})
