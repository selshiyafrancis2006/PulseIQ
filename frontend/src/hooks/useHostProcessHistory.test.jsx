import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { apiFetch } from '../utils/apiFetch'
import useHostProcessHistory from './useHostProcessHistory'

vi.mock('../utils/apiFetch', () => ({
  apiFetch: vi.fn(),
}))

const historyResponse = {
  host_id: 1,
  range: '1h',
  pid: 101,
  samples: [
    {
      timestamp: '2026-12-03T07:00:00.000Z',
      cpu: 12,
      memory: 120,
      source: 'raw',
    },
  ],
}

const respondWith = (body = historyResponse) => {
  apiFetch.mockResolvedValue({
    ok: true,
    json: vi.fn().mockResolvedValue(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('useHostProcessHistory', () => {
  test('loads history for the selected host and process', async () => {
    respondWith()

    const { result } = renderHook(() =>
      useHostProcessHistory(1, 101)
    )

    expect(result.current.loading).toBe(true)

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(apiFetch).toHaveBeenCalledTimes(1)
    expect(apiFetch.mock.calls[0][0]).toMatch(
      /\/api\/hosts\/1\/processes\/history\?range=1h&pid=101$/
    )
    expect(result.current.data).toEqual(historyResponse)
    expect(result.current.error).toBeNull()
  })

  test('requests the selected time range', async () => {
    respondWith({ ...historyResponse, range: '7d' })

    const { result } = renderHook(() =>
      useHostProcessHistory(1, 101, '7d')
    )

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(apiFetch.mock.calls[0][0]).toMatch(/range=7d/)
    expect(result.current.data.range).toBe('7d')
  })

  test('asks for one process when its start time is known', async () => {
    respondWith()

    const { result } = renderHook(() =>
      useHostProcessHistory(1, 101, '1h', true, '2026-12-03T07:00:00.000Z')
    )

    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(apiFetch.mock.calls[0][0]).toMatch(
      /pid=101&started_at=2026-12-03T07%3A00%3A00\.000Z$/
    )
  })

  test('reloads when the host or PID changes', async () => {
    respondWith()

    const { result, rerender } = renderHook(
      ({ hostId, pid }) => useHostProcessHistory(hostId, pid),
      { initialProps: { hostId: 1, pid: 101 } }
    )

    await waitFor(() => expect(result.current.loading).toBe(false))

    rerender({ hostId: 2, pid: 202 })

    await waitFor(() => {
      expect(apiFetch).toHaveBeenCalledTimes(2)
    })

    expect(apiFetch.mock.calls[1][0]).toMatch(
      /\/api\/hosts\/2\/processes\/history\?range=1h&pid=202$/
    )
  })

  test('does not fetch when disabled or missing host and PID', () => {
    const { rerender } = renderHook(
      ({ hostId, pid, enabled }) =>
        useHostProcessHistory(hostId, pid, '1h', enabled),
      { initialProps: { hostId: 1, pid: 101, enabled: false } }
    )

    rerender({ hostId: null, pid: 101, enabled: true })
    rerender({ hostId: 1, pid: null, enabled: true })

    expect(apiFetch).not.toHaveBeenCalled()
  })

  test('returns an empty sample list when the API has no history', async () => {
    respondWith({ ...historyResponse, samples: [] })

    const { result } = renderHook(() =>
      useHostProcessHistory(1, 101)
    )

    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(result.current.data.samples).toEqual([])
    expect(result.current.error).toBeNull()
  })

  test('exposes API errors', async () => {
    apiFetch.mockResolvedValue({ ok: false, status: 500 })

    const { result } = renderHook(() =>
      useHostProcessHistory(1, 101)
    )

    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(result.current.data).toBeNull()
    expect(result.current.error).toBeInstanceOf(Error)
    expect(result.current.error.message).toBe('Request failed (500)')
  })
})
