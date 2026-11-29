import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { apiFetch } from '../../utils/apiFetch'
import AddWidgetModal from './AddWidgetModal'

vi.mock('../../utils/apiFetch', () => ({
  apiFetch: vi.fn(),
}))

const hosts = [
  { id: 1, name: 'web-1' },
  { id: 2, name: 'web-2' },
]

const servicesFor = {
  1: ['orders', 'billing'],
  2: ['search'],
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})

  apiFetch.mockImplementation(async (url) => {
    if (url.includes('/api/apm/services')) {
      const hostId = new URL(url, 'http://x').searchParams.get('host_id')

      return {
        ok: true,
        json: async () => ({
          services: (servicesFor[hostId] || []).map((name) => ({ service_name: name })),
        }),
      }
    }

    return { ok: true, json: async () => [] }
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

const openApmForm = () => {
  const onAdd = vi.fn()

  render(<AddWidgetModal hosts={hosts} onClose={vi.fn()} onAdd={onAdd} />)

  fireEvent.change(screen.getByDisplayValue('Metric Chart'), { target: { value: 'apm_summary' } })

  return onAdd
}

describe('AddWidgetModal APM widget', () => {
  test('offers the host services, sorted, after "All services"', async () => {
    openApmForm()

    await screen.findByRole('option', { name: 'billing' })

    const options = screen.getAllByRole('option').map((option) => option.textContent)
    const start = options.indexOf('All services')

    expect(options.slice(start)).toEqual(['All services', 'billing', 'orders'])
  })

  test('adds a widget for all services by default', async () => {
    const onAdd = openApmForm()

    await screen.findByRole('option', { name: 'billing' })

    fireEvent.click(screen.getByRole('button', { name: 'Add Widget' }))

    expect(onAdd).toHaveBeenCalledWith({
      type: 'apm_summary',
      config: { host_id: 1 },
      title: 'APM · web-1',
    })
  })

  test('adds a widget pinned to the chosen service', async () => {
    const onAdd = openApmForm()

    await screen.findByRole('option', { name: 'billing' })

    fireEvent.change(screen.getByDisplayValue('All services'), { target: { value: 'billing' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add Widget' }))

    expect(onAdd).toHaveBeenCalledWith({
      type: 'apm_summary',
      config: { host_id: 1, service: 'billing' },
      title: 'APM · web-1 · billing',
    })
  })

  test('changing host clears the service and loads that host\'s services', async () => {
    const onAdd = openApmForm()

    await screen.findByRole('option', { name: 'billing' })

    fireEvent.change(screen.getByDisplayValue('All services'), { target: { value: 'billing' } })

    fireEvent.change(screen.getByDisplayValue('web-1'), { target: { value: '2' } })

    await screen.findByRole('option', { name: 'search' })

    expect(screen.queryByRole('option', { name: 'billing' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Add Widget' }))

    expect(onAdd).toHaveBeenCalledWith({
      type: 'apm_summary',
      config: { host_id: 2 },
      title: 'APM · web-2',
    })
  })

  test('still lets the person add the widget when the services request fails', async () => {
    apiFetch.mockImplementation(async (url) => {
      if (url.includes('/api/apm/services')) throw new Error('boom')
      return { ok: true, json: async () => [] }
    })

    const onAdd = openApmForm()

    await waitFor(() => expect(console.error).toHaveBeenCalled())

    fireEvent.click(screen.getByRole('button', { name: 'Add Widget' }))

    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({
      type: 'apm_summary',
      config: { host_id: 1 },
    }))
  })
})
