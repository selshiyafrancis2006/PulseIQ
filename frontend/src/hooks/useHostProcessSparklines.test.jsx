import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { apiFetch } from '../utils/apiFetch'
import useHostProcessSparklines from './useHostProcessSparklines'

vi.mock('../utils/apiFetch', () => ({
  apiFetch: vi.fn(),
}))

const sparklinesResponse = {
  host_id: 1,
  processes: [
    {
      pid: 101,
      name: 'nginx',
      samples: [
        { timestamp: '2026-12-03T10:00:00.000Z', cpu: 12, memory: 120 },
        { timestamp: '2026-12-03T10:01:00.000Z', cpu: 18, memory: 130 },
      ],
    },
  ],
}

const respondWith = (body = sparklinesResponse) => {
  apiFetch.mockResolvedValue({
    ok: true,
    json: vi.fn().mockResolvedValue(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('useHostProcessSparklines', () => {
  test('loads sparklines for the selected host', async () => {
    respondWith()

    const { result } = renderHook(() => useHostProcessSparklines(1))

    expect(result.current.loading).toBe(true)

    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(apiFetch).toHaveBeenCalledTimes(1)
    expect(apiFetch.mock.calls[0][0]).toMatch(
      /\/api\/hosts\/1\/processes\/sparklines\?range=1h$/
    )
    expect(result.current.data).toEqual(sparklinesResponse)
    expect(result.current.error).toBeNull()
  })

  test('reloads when the host changes', async () => {
    respondWith()

    const { result, rerender } = renderHook(
      ({ hostId }) => useHostProcessSparklines(hostId),
      { initialProps: { hostId: 1 } }
    )

    await waitFor(() => expect(result.current.loading).toBe(false))

    rerender({ hostId: 2 })

    await waitFor(() => {
      expect(apiFetch).toHaveBeenCalledTimes(2)
    })

    expect(apiFetch.mock.calls[1][0]).toMatch(
      /\/api\/hosts\/2\/processes\/sparklines\?range=1h$/
    )
  })

  test('does not fetch when disabled or host is missing', () => {
    const { rerender } = renderHook(
      ({ hostId, enabled }) =>
        useHostProcessSparklines(hostId, enabled),
      { initialProps: { hostId: 1, enabled: false } }
    )

    rerender({ hostId: null, enabled: true })

    expect(apiFetch).not.toHaveBeenCalled()
  })

  test('returns an empty process list when no sparklines exist', async () => {
    respondWith({ ...sparklinesResponse, processes: [] })

    const { result } = renderHook(() => useHostProcessSparklines(1))

    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(result.current.data.processes).toEqual([])
    expect(result.current.error).toBeNull()
  })

  test('exposes API errors', async () => {
    apiFetch.mockResolvedValue({ ok: false, status: 500 })

    const { result } = renderHook(() => useHostProcessSparklines(1))

    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(result.current.data).toBeNull()
    expect(result.current.error).toBeInstanceOf(Error)
    expect(result.current.error.message).toBe('Request failed (500)')
  })

  test('passes an abort signal to the request', async () => {
    respondWith()

    renderHook(() => useHostProcessSparklines(1))

    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1))

    expect(apiFetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal)
  })

  test('asks for the chosen range and starts over when it changes', async () => {
    respondWith()

    const { result, rerender } = renderHook(
      ({ range }) => useHostProcessSparklines(1, true, range),
      { initialProps: { range: '6h' } }
    )

    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(apiFetch.mock.calls[0][0]).toMatch(/sparklines\?range=6h$/)

    rerender({ range: '24h' })

    expect(result.current.data).toBeNull()

    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2))

    expect(apiFetch.mock.calls[1][0]).toMatch(/sparklines\?range=24h$/)
  })

  test('reloads quietly when the refresh key changes', async () => {
    respondWith()

    const { result, rerender } = renderHook(
      ({ refreshKey }) => useHostProcessSparklines(1, true, '1h', refreshKey),
      { initialProps: { refreshKey: 'a' } }
    )

    await waitFor(() => expect(result.current.data).toEqual(sparklinesResponse))

    rerender({ refreshKey: 'b' })

    // the old trends stay until the new ones arrive
    expect(result.current.data).toEqual(sparklinesResponse)
    expect(result.current.loading).toBe(false)

    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2))
  })
})
