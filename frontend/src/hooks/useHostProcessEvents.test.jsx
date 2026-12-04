import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { apiFetch } from '../utils/apiFetch'
import useHostProcessEvents from './useHostProcessEvents'

vi.mock('../utils/apiFetch', () => ({
  apiFetch: vi.fn(),
}))

const eventsResponse = {
  host_id: 1,
  range: '24h',
  events: [
    {
      event_id: 'event-1',
      event_type: 'PROCESS_STARTED',
      pid: 101,
      name: 'nginx',
      occurred_at: '2026-12-03T10:00:00.000Z',
    },
  ],
}

const respondWith = (body = eventsResponse) => {
  apiFetch.mockResolvedValue({
    ok: true,
    json: vi.fn().mockResolvedValue(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('useHostProcessEvents', () => {
  test('loads events for the selected host', async () => {
    respondWith()

    const { result } = renderHook(() => useHostProcessEvents(1))

    expect(result.current.loading).toBe(true)

    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(apiFetch).toHaveBeenCalledTimes(1)
    expect(apiFetch.mock.calls[0][0]).toMatch(
      /\/api\/hosts\/1\/processes\/events\?range=24h&limit=20$/
    )
    expect(result.current.data).toEqual(eventsResponse)
    expect(result.current.error).toBeNull()
  })

  test('requests the selected range and limit', async () => {
    respondWith({ ...eventsResponse, range: '7d' })

    const { result } = renderHook(() =>
      useHostProcessEvents(1, '7d', 50)
    )

    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(apiFetch.mock.calls[0][0]).toMatch(
      /range=7d&limit=50$/
    )
    expect(result.current.data.range).toBe('7d')
  })

  test('reloads when the host changes', async () => {
    respondWith()

    const { result, rerender } = renderHook(
      ({ hostId }) => useHostProcessEvents(hostId),
      { initialProps: { hostId: 1 } }
    )

    await waitFor(() => expect(result.current.loading).toBe(false))

    rerender({ hostId: 2 })

    await waitFor(() => {
      expect(apiFetch).toHaveBeenCalledTimes(2)
    })

    expect(apiFetch.mock.calls[1][0]).toMatch(
      /\/api\/hosts\/2\/processes\/events/
    )
  })

  test('reloads when the range changes', async () => {
    respondWith()

    const { result, rerender } = renderHook(
      ({ range }) => useHostProcessEvents(1, range),
      { initialProps: { range: '24h' } }
    )

    await waitFor(() => expect(result.current.loading).toBe(false))

    rerender({ range: '6h' })

    await waitFor(() => {
      expect(apiFetch).toHaveBeenCalledTimes(2)
    })

    expect(apiFetch.mock.calls[1][0]).toMatch(/range=6h/)
  })

  test('does not fetch when disabled or host is missing', () => {
    const { rerender } = renderHook(
      ({ hostId, enabled }) =>
        useHostProcessEvents(hostId, '24h', 20, enabled),
      { initialProps: { hostId: 1, enabled: false } }
    )

    rerender({ hostId: null, enabled: true })

    expect(apiFetch).not.toHaveBeenCalled()
  })

  test('returns an empty event list when no events exist', async () => {
    respondWith({ ...eventsResponse, events: [] })

    const { result } = renderHook(() => useHostProcessEvents(1))

    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(result.current.data.events).toEqual([])
    expect(result.current.error).toBeNull()
  })

  test('exposes API errors', async () => {
    apiFetch.mockResolvedValue({ ok: false, status: 500 })

    const { result } = renderHook(() => useHostProcessEvents(1))

    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(result.current.data).toBeNull()
    expect(result.current.error).toBeInstanceOf(Error)
    expect(result.current.error.message).toBe('Request failed (500)')
  })

  test('passes an abort signal to the request', async () => {
    respondWith()

    renderHook(() => useHostProcessEvents(1))

    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1))

    expect(apiFetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal)
  })

  test('reloads quietly when the refresh key changes', async () => {
    respondWith()

    const { result, rerender } = renderHook(
      ({ refreshKey }) => useHostProcessEvents(1, '24h', 20, true, refreshKey),
      { initialProps: { refreshKey: 'a' } }
    )

    await waitFor(() => expect(result.current.data).toEqual(eventsResponse))

    rerender({ refreshKey: 'b' })

    expect(result.current.data).toEqual(eventsResponse)
    expect(result.current.loading).toBe(false)

    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2))
  })
})
