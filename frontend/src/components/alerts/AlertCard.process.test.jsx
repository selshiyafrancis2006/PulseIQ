import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import AlertCard from './AlertCard'

const processAlert = {
  id: 31,
  metric_name: 'process_cpu',
  current_value: 96,
  threshold_value: 90,
  severity: 'Critical',
  timestamp: '2026-12-03T10:00:00Z',
  process_name: 'node.exe',
  process_pid: 4200,
  process_started_at: '2026-12-03T09:00:00Z',
  resolved_at: null,
}

describe('AlertCard process alerts', () => {
  it('shows process identity, CPU units and triggered status', () => {
    render(<AlertCard alert={processAlert} />)

    expect(screen.getByText('PROCESS CPU')).toBeInTheDocument()
    expect(screen.getByText('96%')).toBeInTheDocument()
    expect(screen.getByText('90%')).toBeInTheDocument()
    expect(screen.getByText('Process: node.exe')).toBeInTheDocument()
    expect(screen.getByText('PID: 4200')).toBeInTheDocument()
    expect(screen.getByText('Triggered')).toBeInTheDocument()
  })

  it('uses resolved_at for memory-rule recovery', () => {
    render(
      <AlertCard
        alert={{
          ...processAlert,
          metric_name: 'process_memory_mb',
          current_value: 40,
          threshold_value: 100,
          resolved_at: '2026-12-03T10:10:00Z',
        }}
      />
    )

    expect(screen.getByText('PROCESS MEMORY')).toBeInTheDocument()
    expect(screen.getByText('40MB')).toBeInTheDocument()
    expect(screen.getByText('Resolved')).toBeInTheDocument()
  })
})