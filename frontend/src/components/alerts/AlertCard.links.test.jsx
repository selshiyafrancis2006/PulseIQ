import { describe, expect, it } from 'vitest'
import { render as rtlRender, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import AlertCard from './AlertCard'

const render = (ui) => rtlRender(ui, { wrapper: MemoryRouter })

describe('AlertCard deep links', () => {
  it('links the host name to its detail page', () => {
    render(<AlertCard alert={{
      id: 1, host_id: 42, host_name: 'api-primary',
      metric_name: 'cpu_usage', current_value: 95, threshold_value: 80,
      timestamp: '2026-12-03T10:00:00Z',
    }} />)

    expect(screen.getByRole('link', { name: 'api-primary' }))
      .toHaveAttribute('href', '/hosts/42')
  })

  it('links a watched process with its host and PID', () => {
    render(<AlertCard alert={{
      id: 2, host_id: 42, metric_name: 'process_cpu',
      process_name: 'node.exe', process_pid: 4200,
      current_value: 95, threshold_value: 80,
      timestamp: '2026-12-03T10:00:00Z',
    }} />)

    expect(screen.getByRole('link', { name: 'node.exe' }))
      .toHaveAttribute('href', '/processes?host=42&pid=4200')
  })

  it('links an APM service and encodes its name', () => {
    render(<AlertCard alert={{
      id: 3, host_id: 42, metric_name: 'apm_p95_ms',
      service_name: 'checkout api', current_value: 900, threshold_value: 500,
      timestamp: '2026-12-03T10:00:00Z',
    }} />)

    expect(screen.getByRole('link', { name: 'checkout api' }))
      .toHaveAttribute('href', '/apm?host=42&service=checkout%20api')
  })

  it('links a standard alert rule with its typed ID', () => {
    render(<AlertCard alert={{
      id: 4, host_id: 42, rule_id: 17, metric_name: 'cpu_usage',
      current_value: 95, threshold_value: 80,
      timestamp: '2026-12-03T10:00:00Z',
    }} />)

    expect(screen.getByRole('link', { name: 'Rule #17' }))
      .toHaveAttribute('href', '/alerts?rule=alert:17')
  })

  it('links a watched-process rule with its typed ID', () => {
    render(<AlertCard alert={{
      id: 5, host_id: 42, rule_id: 17, metric_name: 'process_cpu',
      process_name: 'node.exe', process_pid: 4200,
      current_value: 95, threshold_value: 80,
      timestamp: '2026-12-03T10:00:00Z',
    }} />)

    expect(screen.getByRole('link', { name: 'Rule #17' }))
      .toHaveAttribute('href', '/alerts?rule=process:17')
  })

  it('keeps host text non-clickable when the host ID is missing', () => {
    render(<AlertCard alert={{
      id: 6, host_name: 'unknown-id-host', metric_name: 'cpu_usage',
      current_value: 95, threshold_value: 80,
      timestamp: '2026-12-03T10:00:00Z',
    }} />)

    expect(screen.getByText('unknown-id-host')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'unknown-id-host' }))
      .not.toBeInTheDocument()
  })
})