import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import AlertCard from './AlertCard'

const base = {
  id: 1,
  metric_name: 'cpu_usage',
  current_value: 91.23456,
  threshold_value: 80,
  severity: 'Warning',
  timestamp: '2026-12-01T10:00:00Z'
}

const show = (props) =>
  render(
    <MemoryRouter>
      <AlertCard alert={{ ...base, ...props }} />
    </MemoryRouter>
  )

describe('AlertCard values and actions', () => {
  it('rounds host metric values and shows the unit', () => {
    show()
    expect(screen.getByText('91.23%')).toBeTruthy()
    expect(screen.getByText('80.00%')).toBeTruthy()
  })

  it('offers no acknowledge button on a resolved alert', () => {
    show({ resolved_at: '2026-12-01T11:00:00Z' })
    expect(screen.queryByRole('button', { name: /acknowledge/i })).toBeNull()
  })

  it('offers no unacknowledge button on a resolved alert', () => {
    show({
      resolved_at: '2026-12-01T11:00:00Z',
      acknowledged_at: '2026-12-01T10:30:00Z'
    })
    expect(screen.queryByRole('button', { name: /acknowledge/i })).toBeNull()
  })
})
