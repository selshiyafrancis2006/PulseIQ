import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import api from '../services/api'
import Logs from './Logs'

vi.mock('../services/api', () => ({ default: { get: vi.fn() } }))

// Requests for the list, the chart and the hosts are answered separately.
const logsGet = vi.fn()
const histogramGet = vi.fn()

const histogram = {
  from: '2026-12-27T02:00:00.000Z',
  to: '2026-12-27T02:03:59.999Z',
  stepSeconds: 60,
  buckets: [0, 1, 2, 3].map((minute) => ({
    start: `2026-12-27T02:0${minute}:00.000Z`,
    ERROR: minute, WARN: 0, INFO: 1, DEBUG: 0
  }))
}

const open = (url = '/logs') =>
  render(<MemoryRouter initialEntries={[url]}><Logs /></MemoryRouter>)

const log = (id, over = {}) => ({
  id,
  level: 'INFO',
  service: 'PulseIQ Backend',
  source: 'Express',
  method: 'POST',
  endpoint: '/api/things',
  status_code: 201,
  response_time_ms: 0,
  ip_address: '10.0.0.1',
  message: `message ${id}`,
  created_at: '2026-12-27T02:00:00.000Z',
  ...over
})

const page = (logs, nextCursor = null) => ({ data: { logs, nextCursor } })
const advance = (ms) => act(() => vi.advanceTimersByTimeAsync(ms))

describe('Logs page', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    api.get.mockReset()
    logsGet.mockReset()
    histogramGet.mockReset()
    histogramGet.mockResolvedValue({ data: histogram })
    api.get.mockImplementation((url, config) => {
      if (url === '/hosts') return Promise.resolve({ data: [{ id: 7, name: 'web-1' }] })
      if (url === '/logs/histogram') return histogramGet(url, config)
      return logsGet(url, config)
    })
    logsGet.mockResolvedValue(page([log(1)]))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  test('sends filters to the server', async () => {
    open()
    await advance(0)

    fireEvent.click(screen.getByRole('button', { name: 'Error' }))
    fireEvent.change(screen.getByPlaceholderText(/search logs/i), {
      target: { value: 'boom' }
    })
    await advance(400)

    expect(logsGet.mock.lastCall[1].params).toEqual({
      range: '15m', level: 'ERROR', search: 'boom'
    })
  })

  test('does not start a poll while one is running', async () => {
    logsGet.mockReturnValue(new Promise(() => {}))
    open()
    await advance(30000)

    expect(logsGet).toHaveBeenCalledTimes(1)
  })

  test('polls while live and stops when paused', async () => {
    open()
    await advance(5000)
    expect(logsGet).toHaveBeenCalledTimes(2)

    fireEvent.click(screen.getByRole('button', { name: /live/i }))
    await advance(30000)
    expect(logsGet).toHaveBeenCalledTimes(2)
  })

  test('keeps old results when a refresh fails', async () => {
    open()
    await advance(0)
    logsGet.mockRejectedValue(new Error('down'))
    await advance(5000)

    expect(screen.getByRole('alert').textContent).toContain('last results')
    expect(screen.getByText('message 1')).toBeTruthy()
  })

  test('loading older logs appends them and pauses', async () => {
    logsGet.mockResolvedValueOnce(page([log(2)], 'abc'))
    logsGet.mockResolvedValue(page([log(1)]))
    open()
    await advance(0)

    fireEvent.click(screen.getByRole('button', { name: /load older/i }))
    await advance(30000)

    expect(logsGet.mock.lastCall[1].params.cursor).toBe('abc')
    expect(logsGet).toHaveBeenCalledTimes(2)
    expect(screen.getByText('message 2')).toBeTruthy()
    expect(screen.getByText('message 1')).toBeTruthy()
    expect(screen.getByRole('button', { name: /paused/i })).toBeTruthy()
  })

  test('ignores repeated Load Older clicks while a request is pending', async () => {
    let resolveOlder;

    logsGet.mockResolvedValueOnce(page([log(2)], 'abc'))
    logsGet.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveOlder = resolve
      })
    )

    open()
    await advance(0)

    const loadOlder = screen.getByRole('button', { name: /load older/i })

    fireEvent.click(loadOlder)
    fireEvent.click(loadOlder)

    expect(logsGet).toHaveBeenCalledTimes(2)

    await act(async () => {
      resolveOlder(page([log(1)]))
    })

    expect(screen.getByText('message 1')).toBeTruthy()
    expect(screen.getByText('message 2')).toBeTruthy()
  })
  test('shows the stored detail fields, including zero', async () => {
    open()
    await advance(0)
    fireEvent.click(screen.getByText('message 1'))

    expect(screen.getByText('10.0.0.1')).toBeTruthy()
    expect(screen.getByText('/api/things')).toBeTruthy()
    expect(screen.getByText('201')).toBeTruthy()
    expect(screen.getByText('0 ms')).toBeTruthy()
  })

  test('restores filters from the URL', async () => {
    open('/logs?q=status_code%3A500&level=ERROR&range=1h&host=7&service=api')
    await advance(0)

    const expected = {
      range: '1h', level: 'ERROR', host: '7', search: 'status_code:500', service: 'api'
    }

    expect(logsGet.mock.lastCall[1].params).toEqual(expected)
    expect(histogramGet.mock.lastCall[1].params).toEqual(expected)
    expect(screen.getByPlaceholderText(/search logs/i).value).toBe('status_code:500')
    expect(screen.getByLabelText('Host').value).toBe('7')
  })

  test('filters by host', async () => {
    open()
    await advance(0)

    fireEvent.change(screen.getByLabelText('Host'), { target: { value: '7' } })
    await advance(0)

    expect(logsGet.mock.lastCall[1].params).toEqual({ range: '15m', host: '7' })
  })

  test('dragging the chart zooms, stops polling and can be reset', async () => {
    open()
    await advance(0)

    const chart = screen.getByTestId('log-histogram')

    chart.getBoundingClientRect = () => ({ left: 0, width: 400 })
    fireEvent.pointerDown(chart, { clientX: 250, button: 0 })
    fireEvent.pointerMove(chart, { clientX: 150 })
    fireEvent.pointerUp(chart, { clientX: 150 })
    await advance(0)

    expect(logsGet.mock.lastCall[1].params).toEqual({
      from: '2026-12-27T02:01:00.000Z',
      to: '2026-12-27T02:02:59.999Z'
    })

    const calls = logsGet.mock.calls.length

    await advance(30000)
    expect(logsGet).toHaveBeenCalledTimes(calls)

    fireEvent.click(screen.getByRole('button', { name: /reset zoom/i }))
    await advance(0)
    expect(logsGet.mock.lastCall[1].params).toEqual({ range: '15m' })
  })
})
