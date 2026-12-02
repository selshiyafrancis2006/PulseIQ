import { beforeEach, describe, expect, test, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import useHostProcesses from '../../hooks/useHostProcesses'
import TopProcessesCard from './TopProcessesCard'

vi.mock('../../hooks/useHostProcesses', () => ({ default: vi.fn() }))

const renderCard = () =>
  render(
    <MemoryRouter>
      <TopProcessesCard hostId={7} />
    </MemoryRouter>
  )

beforeEach(() => {
  useHostProcesses.mockReset()
})

describe('TopProcessesCard', () => {
  test('lists the five busiest by CPU and links to the host on the Processes page', () => {
    useHostProcesses.mockReturnValue({
      data: {
        collected_at: new Date().toISOString(),
        processes: Array.from({ length: 8 }, (_, i) => ({
          pid: i + 1,
          name: `proc-${i + 1}`,
          cpu: i,
          memory: 10,
        })),
      },
      error: '',
      loading: false,
    })

    renderCard()

    expect(screen.getAllByRole('listitem')).toHaveLength(5)
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('proc-8')
    expect(screen.getByRole('link', { name: 'View all' })).toHaveAttribute(
      'href',
      '/processes?host=7'
    )
  })

  test('says when nothing has been reported', () => {
    useHostProcesses.mockReturnValue({
      data: { collected_at: null, processes: [] },
      error: '',
      loading: false,
    })

    renderCard()

    expect(screen.getByText('No processes reported yet.')).toBeInTheDocument()
  })
})
