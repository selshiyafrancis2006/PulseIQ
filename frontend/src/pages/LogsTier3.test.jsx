import { startSession } from '../utils/session';
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import api from '../services/api'
import Logs from './Logs'

vi.mock('../services/api', () => ({ default: { get: vi.fn(), post: vi.fn(), delete: vi.fn() } }))

const TRACE = 'a'.repeat(32)
const log = (id) => ({
  id, level: 'ERROR', message: `message ${id}`, host_id: 7, trace_id: TRACE,
  created_at: '2026-12-27T02:00:00.000Z'
})

const sockets = []
class FakeSocket {
  constructor(url) { this.url = url; sockets.push(this) }
  close() {}
}

const logsGet = vi.fn()
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))
const open = async () => {
  render(<MemoryRouter initialEntries={['/logs']}><Logs /></MemoryRouter>)
  await settle()
}

describe('Logs tier 3', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', FakeSocket)
    startSession({ token: 'jwt' })
    sockets.length = 0
    logsGet.mockReset().mockResolvedValue({ data: { logs: [log(2), log(1)], nextCursor: null } })
    api.get.mockReset().mockImplementation((url, config) => {
      if (url === '/logs') return logsGet(url, config)
      if (url === '/logs/patterns') {
        return Promise.resolve({
          data: { patterns: [{ id: 'f'.repeat(32), pattern: 'order <n>', count: 3, last_seen: log(1).created_at }] }
        })
      }
      return Promise.resolve({ data: [] })
    })
    api.post.mockReset().mockResolvedValue({ data: {} })
  })

  afterEach(() => {
    localStorage.clear()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  test('refetches when the socket reports new logs and polls slowly meanwhile', async () => {
    await open()
    expect(sockets[0].url).toContain('channel=logs')

    await act(async () => sockets[0].onopen())
    await settle()
    const before = logsGet.mock.calls.length

    await settle(10000)
    expect(logsGet).toHaveBeenCalledTimes(before)

    await act(async () => sockets[0].onmessage({ data: '{"type":"logs"}' }))
    await settle()
    expect(logsGet).toHaveBeenCalledTimes(before + 1)
  })

  test('moves through rows with j and k and links to the trace and host', async () => {
    await open()

    fireEvent.keyDown(document.body, { key: 'j' })
    fireEvent.keyDown(document.body, { key: 'j' })
    expect(document.activeElement.textContent).toContain('message 1')
    expect(screen.getByRole('link', { name: 'Open trace' }).getAttribute('href'))
      .toBe(`/apm/traces/${TRACE}?host_id=7`)
    expect(screen.getByRole('link', { name: 'Host metrics' }).getAttribute('href')).toBe('/hosts/7')

    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByRole('link', { name: 'Open trace' })).toBeNull()

    fireEvent.keyDown(document.body, { key: '/' })
    expect(document.activeElement).toBe(screen.getByLabelText('Search logs'))
  })

  test('opening a pattern filters the list by it', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Patterns' }))
    await settle()
    fireEvent.click(screen.getByText('order <n>'))
    await settle(400)

    expect(logsGet.mock.lastCall[1].params).toEqual({
      range: '15m', level: 'ERROR', search: `pattern:${'f'.repeat(32)}`
    })
  })

  test('creates an alert from the current filters', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Error' }))
    fireEvent.click(screen.getByRole('button', { name: 'Alerts' }))
    await settle()
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'spike' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create alert' }))
    await settle()

    expect(api.post).toHaveBeenCalledWith('/logs/alerts', {
      name: 'spike', threshold: 20, window_minutes: 5, filters: { level: 'ERROR' }
    })
  })
})
