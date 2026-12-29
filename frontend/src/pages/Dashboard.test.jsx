import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import Dashboard from './Dashboard'
import { apiFetch } from '../utils/apiFetch'

vi.mock('../utils/apiFetch', () => ({ apiFetch: vi.fn() }))
vi.mock('react-chartjs-2', () => ({ Line: () => null }))
vi.mock('../hooks/useHosts', () => {
  const hosts = [{ id: 1, name: 'db-01' }]
  return {
    default: () => ({ hosts, selectedHostId: 1, setSelectedHostId: () => {} })
  }
})

const sample = ageMs => ({
  cpu_usage: 41.2,
  memory_usage: 55,
  disk_usage: 61,
  network_in: 12,
  collected_at: new Date(Date.now() - ageMs).toISOString()
})

let latest

beforeEach(() => {
  apiFetch.mockImplementation(async url => ({
    ok: true,
    json: async () => (url.includes('/api/metrics/latest') ? latest : [])
  }))
})

afterEach(() => vi.clearAllMocks())

const renderPage = () => render(<MemoryRouter><Dashboard /></MemoryRouter>)

test('shows the stored sample before any live one arrives', async () => {
  latest = sample(5000)
  renderPage()

  expect(await screen.findByText('41.2')).toBeTruthy()
  expect(screen.getByText(/Healthy/)).toBeTruthy()
})

test('does not call an old sample healthy', async () => {
  latest = sample(60 * 60 * 1000)
  renderPage()

  expect(await screen.findByText('41.2')).toBeTruthy()
  expect(screen.getByText(/No recent data/)).toBeTruthy()
  expect(screen.queryByText(/Healthy/)).toBeNull()
})

test('says so when a host has never reported', async () => {
  latest = null
  renderPage()

  expect(await screen.findByText(/No data/)).toBeTruthy()
})


test('rejects an invalid timestamp without displaying a false date', async () => {
  latest = {
    cpu_usage: 41.2,
    memory_usage: 55,
    disk_usage: 61,
    network_in: 12,
    collected_at: 'invalid-date'
  }

  renderPage()

  expect(await screen.findByText('41.2')).toBeTruthy()
  expect(screen.getByText(/No recent data/)).toBeTruthy()
  expect(screen.getByText('Last Updated: --')).toBeTruthy()
})