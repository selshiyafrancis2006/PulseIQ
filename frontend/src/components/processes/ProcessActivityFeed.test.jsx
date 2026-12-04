import { beforeEach, describe, expect, test, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import useHostProcessEvents from '../../hooks/useHostProcessEvents'
import ProcessActivityFeed from './ProcessActivityFeed'

vi.mock('../../hooks/useHostProcessEvents', () => ({
  default: vi.fn(),
}))

describe('ProcessActivityFeed', () => {
  beforeEach(() => {
    useHostProcessEvents.mockReset()
    useHostProcessEvents.mockReturnValue({
      data: { events: [] },
      error: null,
      loading: false,
    })
  })

  test('shows loading state', () => {
    useHostProcessEvents.mockReturnValue({
      data: null, error: null, loading: true,
    })
    render(<ProcessActivityFeed hostId={1} />)
    expect(screen.getByRole('status')).toHaveTextContent('Loading process activity')
  })

  test('shows error state', () => {
    useHostProcessEvents.mockReturnValue({
      data: null, error: new Error('Network failure'), loading: false,
    })
    render(<ProcessActivityFeed hostId={1} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Unable to load process activity')
  })

  test('shows empty state', () => {
    render(<ProcessActivityFeed hostId={1} />)
    expect(screen.getByText('No process activity recorded in this range.')).toBeInTheDocument()
  })

  test('renders started and exited process events', () => {
    useHostProcessEvents.mockReturnValue({
      data: {
        events: [
          {
            event_id: 'event-start',
            event_type: 'PROCESS_STARTED',
            name: 'nginx',
            pid: 101,
            occurred_at: '2026-12-03T10:00:00.000Z',
          },
          {
            event_id: 'event-exit',
            event_type: 'PROCESS_EXITED',
            name: 'cron',
            pid: 202,
            occurred_at: '2026-12-03T10:05:00.000Z',
          },
        ],
      },
      error: null,
      loading: false,
    })

    render(<ProcessActivityFeed hostId={1} />)

    expect(screen.getByText('nginx')).toBeInTheDocument()
    expect(screen.getByText('PID 101')).toBeInTheDocument()
    expect(screen.getByText('Started')).toBeInTheDocument()
    expect(screen.getByLabelText('Process started')).toBeInTheDocument()
    expect(screen.getByText('cron')).toBeInTheDocument()
    expect(screen.getByText('PID 202')).toBeInTheDocument()
    expect(screen.getByText('Exited')).toBeInTheDocument()
    expect(screen.getByLabelText('Process exited')).toBeInTheDocument()
  })

  test('changes the requested event range', () => {
    render(<ProcessActivityFeed hostId={7} />)
    expect(useHostProcessEvents).toHaveBeenLastCalledWith(7, '24h', 20, true, null)

    fireEvent.change(screen.getByLabelText('Process activity range'), {
      target: { value: '6h' },
    })

    expect(useHostProcessEvents).toHaveBeenLastCalledWith(7, '6h', 20, true, null)
  })
})