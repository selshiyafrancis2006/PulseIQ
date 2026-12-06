import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import ApmRuleForm from './ApmRuleForm'
import api from '../../services/api'
import { createAlertRule } from '../../services/alert.service'

vi.mock('../../services/api', () => ({ default: { get: vi.fn() } }))
vi.mock('../../services/alert.service', () => ({
  createAlertRule: vi.fn(),
}))

describe('ApmRuleForm', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.get.mockResolvedValue({ data: [{ id: 4, name: 'web-1' }] })
  })

  it('submits the chosen scope and thresholds', async () => {
    const onCreated = vi.fn()
    createAlertRule.mockResolvedValue({ id: 9 })

    render(<ApmRuleForm onCreated={onCreated} onCancel={() => {}} />)

    await screen.findByRole('option', { name: 'web-1' })

    fireEvent.change(screen.getByLabelText(/^Host/), { target: { value: '4' } })
    fireEvent.change(screen.getByLabelText(/^Route/), {
      target: { value: '/api/orders' },
    })
    fireEvent.change(screen.getByLabelText(/^Threshold/), {
      target: { value: '750' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create rule' }))

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith({ id: 9 }))

    expect(createAlertRule).toHaveBeenCalledWith({
      metric_name: 'apm_p95_ms',
      operator: '>',
      threshold: 750,
      window_minutes: 5,
      duration: 1,
      min_requests: 20,
      severity: 'warning',
      is_active: true,
      host_id: 4,
      route: '/api/orders',
    })
  })

  it('creates a disabled rule when Enable is unticked', async () => {
    createAlertRule.mockResolvedValue({ id: 9 })
    render(<ApmRuleForm onCreated={() => {}} onCancel={() => {}} />)

    fireEvent.click(screen.getByLabelText('Enable this rule'))
    fireEvent.click(screen.getByRole('button', { name: 'Create rule' }))

    await waitFor(() => expect(createAlertRule).toHaveBeenCalled())
    expect(createAlertRule.mock.calls[0][0].is_active).toBe(false)
  })

  it('edits a rule and clears fields with null', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    const rule = {
      id: 7, metric_name: 'apm_error_rate', operator: '>', threshold: 5,
      window_minutes: 10, duration: 3, min_requests: 20, host_id: null,
      service_name: null, route: '/api/orders', severity: 'critical',
      is_active: false,
    }

    render(<ApmRuleForm rule={rule} onSave={onSave} onCancel={() => {}} />)

    fireEvent.change(screen.getByLabelText(/^Route/), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(onSave).toHaveBeenCalledWith({
      metric_name: 'apm_error_rate', operator: '>', threshold: 5,
      window_minutes: 10, duration: 3, min_requests: 20, host_id: null,
      service_name: null, route: null, severity: 'critical', is_active: false,
    }))
    expect(createAlertRule).not.toHaveBeenCalled()
  })

  it('hides the condition for a throughput drop rule', async () => {
    render(<ApmRuleForm onCreated={() => {}} onCancel={() => {}} />)

    fireEvent.change(screen.getByLabelText(/^Metric/), {
      target: { value: 'apm_throughput_drop' },
    })

    expect(screen.queryByLabelText(/^Condition/)).not.toBeInTheDocument()
  })

  it('shows the server error and does not close', async () => {
    const onCreated = vi.fn()
    createAlertRule.mockRejectedValue(new Error('Host not found'))

    render(<ApmRuleForm onCreated={onCreated} onCancel={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Create rule' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Host not found')
    expect(onCreated).not.toHaveBeenCalled()
  })
})

