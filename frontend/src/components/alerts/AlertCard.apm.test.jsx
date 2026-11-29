import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import AlertCard from './AlertCard'

const baseAlert = {
  id: 7,
  metric_name: 'apm_p95_latency',
  current_value: 912,
  threshold_value: 500,
  severity: 'Warning',
  timestamp: '2026-11-28T10:00:00Z',
  service_name: 'checkout',
  route: '/api/orders',
  resolved_at: null,
}

describe('AlertCard with APM alerts', () => {
  it('shows the APM metric name, units and scope', () => {
    render(<AlertCard alert={baseAlert} />)

    expect(screen.getByText('APM P95 LATENCY')).toBeInTheDocument()
    expect(screen.getByText('912ms')).toBeInTheDocument()
    expect(screen.getByText('500ms')).toBeInTheDocument()
    expect(screen.getByText(/Service: checkout/)).toBeInTheDocument()
    expect(screen.getByText(/Route: \/api\/orders/)).toBeInTheDocument()
    expect(screen.getByText('Triggered')).toBeInTheDocument()
  })

  it('shows an APM alert as resolved once it recovers', () => {
    render(
      <AlertCard
        alert={{ ...baseAlert, resolved_at: '2026-11-28T10:20:00Z' }}
      />
    )

    expect(screen.getByText('Resolved')).toBeInTheDocument()
  })

  it('keeps showing host metric alerts as before', () => {
    render(
      <AlertCard
        alert={{
          id: 1,
          metric_name: 'cpu_usage',
          current_value: 95,
          threshold_value: 80,
          severity: 'Critical',
          timestamp: '2026-11-28T10:00:00Z',
        }}
      />
    )

    expect(screen.getByText('CPU USAGE')).toBeInTheDocument()
    expect(screen.getByText('Triggered')).toBeInTheDocument()
  })
})
