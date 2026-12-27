import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import api from '../services/api'
import Logs from './Logs'

vi.mock('../services/api', () => ({ default: { get: vi.fn() } }))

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
    api.get.mockResolvedValue(page([log(1)]))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  test('sends filters to the server', async () => {
    render(<Logs />)
    await advance(0)

    fireEvent.click(screen.getByRole('button', { name: 'Error' }))
    fireEvent.change(screen.getByPlaceholderText(/search logs/i), {
      target: { value: 'boom' }
    })
    await advance(400)

    expect(api.get.mock.lastCall[1].params).toEqual({
      range: '15m', level: 'ERROR', search: 'boom'
    })
  })

  test('does not start a poll while one is running', async () => {
    api.get.mockReturnValue(new Promise(() => {}))
    render(<Logs />)
    await advance(30000)

    expect(api.get).toHaveBeenCalledTimes(1)
  })

  test('polls while live and stops when paused', async () => {
    render(<Logs />)
    await advance(5000)
    expect(api.get).toHaveBeenCalledTimes(2)

    fireEvent.click(screen.getByRole('button', { name: /live/i }))
    await advance(30000)
    expect(api.get).toHaveBeenCalledTimes(2)
  })

  test('keeps old results when a refresh fails', async () => {
    render(<Logs />)
    await advance(0)
    api.get.mockRejectedValue(new Error('down'))
    await advance(5000)

    expect(screen.getByRole('alert').textContent).toContain('last results')
    expect(screen.getByText('message 1')).toBeTruthy()
  })

  test('loading older logs appends them and pauses', async () => {
    api.get.mockResolvedValueOnce(page([log(2)], 'abc'))
    api.get.mockResolvedValue(page([log(1)]))
    render(<Logs />)
    await advance(0)

    fireEvent.click(screen.getByRole('button', { name: /load older/i }))
    await advance(30000)

    expect(api.get.mock.lastCall[1].params.cursor).toBe('abc')
    expect(api.get).toHaveBeenCalledTimes(2)
    expect(screen.getByText('message 2')).toBeTruthy()
    expect(screen.getByText('message 1')).toBeTruthy()
    expect(screen.getByRole('button', { name: /paused/i })).toBeTruthy()
  })

  test('ignores repeated Load Older clicks while a request is pending', async () => {
    let resolveOlder;

    api.get.mockResolvedValueOnce(page([log(2)], 'abc'))
    api.get.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveOlder = resolve
      })
    )

    render(<Logs />)
    await advance(0)

    const loadOlder = screen.getByRole('button', { name: /load older/i })

    fireEvent.click(loadOlder)
    fireEvent.click(loadOlder)

    expect(api.get).toHaveBeenCalledTimes(2)

    await act(async () => {
      resolveOlder(page([log(1)]))
    })

    expect(screen.getByText('message 1')).toBeTruthy()
    expect(screen.getByText('message 2')).toBeTruthy()
  })
  test('shows the stored detail fields, including zero', async () => {
    render(<Logs />)
    await advance(0)
    fireEvent.click(screen.getByText('message 1'))

    expect(screen.getByText('10.0.0.1')).toBeTruthy()
    expect(screen.getByText('/api/things')).toBeTruthy()
    expect(screen.getByText('201')).toBeTruthy()
    expect(screen.getByText('0 ms')).toBeTruthy()
  })
})
