import { startSession } from '../utils/session';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, fireEvent, render as baseRender, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { apiFetch } from '../utils/apiFetch'
import useHosts from '../hooks/useHosts'
import useLiveSocket from '../hooks/useLiveSocket'
import useHostProcessEvents from '../hooks/useHostProcessEvents'
import Processes from './Processes'

vi.mock('../utils/apiFetch', () => ({
  apiFetch: vi.fn(),
}))

vi.mock('../hooks/useHosts', () => ({
  default: vi.fn(),
}))

vi.mock('../hooks/useLiveSocket', () => ({
  default: vi.fn(),
}))

vi.mock('../hooks/useHostProcessEvents', () => ({
  default: vi.fn(),
}))
const render = (ui, { url = '/processes' } = {}) =>
  baseRender(ui, {
    wrapper: ({ children }) => (
      <MemoryRouter initialEntries={[url]}>{children}</MemoryRouter>
    ),
  })

const hostsState = (overrides = {}) => ({
  hosts: [
    { id: 1, name: 'web-1' },
    { id: 2, name: 'db-1' },
  ],
  selectedHostId: 1,
  setSelectedHostId: vi.fn(),
  loading: false,
  ...overrides,
})

const snapshot = (overrides = {}) => ({
  host_id: 1,
  collected_at: new Date().toISOString(),
  interval_ms: 30000,
  total_count: 187,
  state_counts: { running: 4, sleeping: 180, unknown: 3 },
  processes: [
    { pid: 11, name: 'nginx', cpu: 5.5, memory: 120, status: 'running' },
    { pid: 22, name: 'cron', cpu: 0, memory: 8, status: 'sleeping' },
  ],
  ...overrides,
})

// Names also appear in the "highest memory / CPU" cards, so look in the table
const inTable = () => within(screen.getByRole('table'))
const findInTable = (text) =>
  waitFor(() => expect(inTable().getByText(text)).toBeInTheDocument())

const respondWith = (body) =>
  apiFetch.mockResolvedValue({ ok: true, json: vi.fn().mockResolvedValue(body) })

beforeEach(() => {
  apiFetch.mockReset()
  useLiveSocket.mockReset()
  useLiveSocket.mockReturnValue('off')
  localStorage.clear()
  useHosts.mockReturnValue(hostsState())
  useHostProcessEvents.mockReturnValue({ data: { events: [] }, error: null, loading: false })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Processes page', () => {
  test("loads the selected host's processes from the per-host endpoint", async () => {
    respondWith(snapshot())

    render(<Processes />)

    await findInTable('nginx')
    expect(inTable().getByText('cron')).toBeInTheDocument()
    expect(
      apiFetch.mock.calls.some(([url]) =>
        /\/api\/hosts\/1\/processes$/.test(url)
      )
    ).toBe(true)
    expect(screen.getByTestId('processes-updated')).toHaveTextContent('Reported')
  })

  test('never calls the old server-wide endpoint', async () => {
    respondWith(snapshot())

    render(<Processes />)
    await findInTable('nginx')

    for (const [url] of apiFetch.mock.calls) {
      expect(url).not.toMatch(/\/api\/processes$/)
    }
  })

  test('explains when the host has not reported processes yet', async () => {
    respondWith({ host_id: 1, collected_at: null, processes: [] })

    render(<Processes />)

    expect(
      await screen.findByText(/has not reported any processes yet/i)
    ).toBeInTheDocument()
  })

  test('warns when the list is older than three reporting intervals', async () => {
    respondWith(snapshot({ collected_at: new Date(Date.now() - 5 * 60 * 1000).toISOString() }))

    render(<Processes />)

    expect(await screen.findByText(/more than 90 seconds old/i)).toBeInTheDocument()
    expect(screen.getByTestId('processes-updated')).toHaveTextContent('Last reported')
  })

  test('uses the interval the agent reports instead of a fixed two minutes', async () => {
    // 2 minutes old: stale for a 30s agent, but fine for one reporting every 60s
    respondWith(
      snapshot({
        interval_ms: 60000,
        collected_at: new Date(Date.now() - 2 * 60 * 1000).toISOString(),
      })
    )

    render(<Processes />)
    await findInTable('nginx')

    expect(screen.queryByTestId('processes-stale')).not.toBeInTheDocument()
    expect(screen.getByTestId('processes-updated')).toHaveTextContent('Reported')
  })

  test('falls back to a 30 second interval for an agent that does not send one', async () => {
    respondWith(
      snapshot({
        interval_ms: null,
        collected_at: new Date(Date.now() - 2 * 60 * 1000).toISOString(),
      })
    )

    render(<Processes />)

    expect(await screen.findByTestId('processes-stale')).toHaveTextContent(
      /more than 90 seconds old/i
    )
  })

  test('says the host is offline when the host status is offline', async () => {
    useHosts.mockReturnValue(
      hostsState({
        hosts: [
          { id: 1, name: 'web-1', status: 'offline' },
          { id: 2, name: 'db-1', status: 'online' },
        ],
      })
    )
    respondWith(snapshot({ collected_at: new Date(Date.now() - 10 * 60 * 1000).toISOString() }))

    render(<Processes />)

    expect(await screen.findByTestId('processes-offline')).toHaveTextContent(/host is offline/i)
    // one banner is enough: the stale warning is not shown on top of it
    expect(screen.queryByTestId('processes-stale')).not.toBeInTheDocument()
  })

  test('does not say offline for an online host', async () => {
    useHosts.mockReturnValue(
      hostsState({ hosts: [{ id: 1, name: 'web-1', status: 'online' }] })
    )
    respondWith(snapshot())

    render(<Processes />)
    await findInTable('nginx')

    expect(screen.queryByTestId('processes-offline')).not.toBeInTheDocument()
  })

  test('shows an error and keeps the page usable when the request fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    apiFetch.mockResolvedValue({ ok: false, status: 500, json: vi.fn() })

    render(<Processes />)

    expect(await screen.findByRole('alert')).toHaveTextContent(/could not load processes/i)
  })

  test('fetches the other host when the selection changes', async () => {
    respondWith(snapshot())

    const { rerender } = render(<Processes />)
    await findInTable('nginx')

    respondWith(
      snapshot({
        host_id: 2,
        processes: [{ pid: 7, name: 'postgres', cpu: 3, memory: 300, status: 'running' }],
      })
    )
    useHosts.mockReturnValue(hostsState({ selectedHostId: 2 }))
    rerender(<Processes />)

    await findInTable('postgres')
    expect(inTable().queryByText('nginx')).not.toBeInTheDocument()
    expect(apiFetch.mock.calls.some(([url]) => /\/api\/hosts\/2\/processes$/.test(url))).toBe(true)
  })

  test('shows a message and fetches nothing when there are no hosts', () => {
    useHosts.mockReturnValue(hostsState({ hosts: [], selectedHostId: null }))

    render(<Processes />)

    expect(screen.getByText(/No hosts yet/i)).toBeInTheDocument()
    expect(apiFetch).not.toHaveBeenCalled()
  })

  test('filters the loaded processes by search text', async () => {
    respondWith(snapshot())

    render(<Processes />)
    await findInTable('nginx')

    fireEvent.change(screen.getByPlaceholderText(/Search PID or Process/i), {
      target: { value: 'cron' },
    })

    await waitFor(() => {
      expect(inTable().queryByText('nginx')).not.toBeInTheDocument()
    })
    expect(inTable().getByText('cron')).toBeInTheDocument()
  })

  test("shows the host's real totals, not the number of listed processes", async () => {
    respondWith(snapshot())

    render(<Processes />)
    await findInTable('nginx')

    expect(screen.getByTestId('processes-total')).toHaveTextContent('187')
    expect(screen.getByTestId('processes-running')).toHaveTextContent('4')
    expect(screen.getByText(/Showing 2 of 2 listed \(host has 187 processes\)/)).toBeInTheDocument()
  })

  test('falls back to the listed processes when the agent sends no totals', async () => {
    respondWith(snapshot({ total_count: null, state_counts: null }))

    render(<Processes />)
    await findInTable('nginx')

    expect(screen.getByTestId('processes-total')).toHaveTextContent('2')
    expect(screen.getByTestId('processes-running')).toHaveTextContent('1')
    expect(screen.getByText(/does not report a total/i)).toBeInTheDocument()
  })

  test('says so when the OS does not report process state', async () => {
    respondWith(
      snapshot({
        total_count: 50,
        state_counts: { unknown: 50 },
        processes: [{ pid: 1, name: 'svchost', cpu: 1, memory: 5, status: 'unknown' }],
      })
    )

    render(<Processes />)
    await findInTable('svchost')

    expect(screen.getByText(/does not report process state/i)).toBeInTheDocument()
    expect(inTable().getByText('Unknown')).toBeInTheDocument()
  })

  test('colours each status pill by state', async () => {
    respondWith(snapshot())

    render(<Processes />)
    await findInTable('nginx')

    const running = inTable().getByText('Running')
    const sleeping = inTable().getByText('Sleeping')

    expect(running.className).toMatch(/text-emerald-400/)
    expect(sleeping.className).toMatch(/text-sky-400/)
    expect(sleeping.className).not.toMatch(/emerald/)
  })

  test('filters by the state the OS reported', async () => {
    respondWith(snapshot())

    render(<Processes />)
    await findInTable('nginx')

    fireEvent.change(screen.getByLabelText('Filter by status'), {
      target: { value: 'sleeping' },
    })

    expect(inTable().queryByText('nginx')).not.toBeInTheDocument()
    expect(inTable().getByText('cron')).toBeInTheDocument()
  })

  describe('sorting', () => {
    const bodyRows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1)
    const names = () => bodyRows().map((row) => within(row).getAllByRole('cell')[0].textContent)
    const header = (name) => inTable().getByRole('columnheader', { name })

    const manyProcesses = () =>
      snapshot({
        processes: [
          { pid: 30, name: 'bravo', cpu: 5, memory: 50, status: 'running' },
          { pid: 10, name: 'Charlie', cpu: 50, memory: 10, status: 'sleeping' },
          { pid: 20, name: 'alpha', cpu: 1, memory: 500, status: 'idle' },
        ],
      })

    test('starts with CPU, highest first, and says so in aria-sort', async () => {
      respondWith(manyProcesses())

      render(<Processes />)
      await findInTable('bravo')

      expect(names()).toEqual(['Charlie', 'bravo', 'alpha'])
      expect(header(/CPU/)).toHaveAttribute('aria-sort', 'descending')
      expect(header(/Memory/)).toHaveAttribute('aria-sort', 'none')
    })

    test('clicking the active header reverses the direction', async () => {
      respondWith(manyProcesses())

      render(<Processes />)
      await findInTable('bravo')

      fireEvent.click(within(header(/CPU/)).getByRole('button'))

      expect(names()).toEqual(['alpha', 'bravo', 'Charlie'])
      expect(header(/CPU/)).toHaveAttribute('aria-sort', 'ascending')
    })

    test('sorts by name (ignoring case) and by PID, smallest first', async () => {
      respondWith(manyProcesses())

      render(<Processes />)
      await findInTable('bravo')

      fireEvent.click(within(header(/Process/)).getByRole('button'))
      expect(names()).toEqual(['alpha', 'bravo', 'Charlie'])
      expect(header(/Process/)).toHaveAttribute('aria-sort', 'ascending')

      fireEvent.click(within(header(/PID/)).getByRole('button'))
      expect(names()).toEqual(['Charlie', 'alpha', 'bravo'])
      expect(header(/PID/)).toHaveAttribute('aria-sort', 'ascending')
    })

    test('the select and the direction button change the sort too', async () => {
      respondWith(manyProcesses())

      render(<Processes />)
      await findInTable('bravo')

      fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'memory' } })
      expect(names()).toEqual(['alpha', 'bravo', 'Charlie'])
      expect(header(/Memory/)).toHaveAttribute('aria-sort', 'descending')

      fireEvent.click(screen.getByRole('button', { name: /click to reverse/i }))
      expect(names()).toEqual(['Charlie', 'bravo', 'alpha'])
      expect(header(/Memory/)).toHaveAttribute('aria-sort', 'ascending')
    })

    test('headers are real buttons, so the keyboard can use them', async () => {
      respondWith(manyProcesses())

      render(<Processes />)
      await findInTable('bravo')

      const button = within(header(/Memory/)).getByRole('button')

      expect(button.tagName).toBe('BUTTON')
      expect(button).toHaveAttribute('type', 'button')
    })
  })

  test('no longer shows a Last Updated column', async () => {
    respondWith(snapshot())

    render(<Processes />)
    await findInTable('nginx')

    expect(inTable().queryByText(/last updated/i)).not.toBeInTheDocument()
    expect(inTable().queryAllByRole('columnheader')).toHaveLength(5)
  })

  test('shows a skeleton, not zeros, until the first response', () => {
    apiFetch.mockReturnValue(new Promise(() => {}))

    render(<Processes />)

    expect(screen.getAllByTestId('processes-skeleton')).toHaveLength(4)
    expect(screen.queryByTestId('processes-total')).not.toBeInTheDocument()
    expect(screen.getByRole('table')).toHaveAttribute('aria-busy', 'true')
  })

  test('opens the host named in the URL', async () => {
    respondWith(snapshot({ host_id: 2 }))

    render(<Processes />, { url: '/processes?host=2' })
    await findInTable('nginx')

    expect(apiFetch.mock.calls[0][0]).toMatch(/\/api\/hosts\/2\/processes$/)
  })

  test('opens and highlights the PID named in the URL', async () => {
    respondWith(snapshot({ host_id: 2 }))

    render(<Processes />, { url: '/processes?host=2&pid=22' })

    await findInTable('cron')
    expect(screen.getByPlaceholderText(/Search PID or Process/i)).toHaveValue('22')
    expect(inTable().queryByText('nginx')).not.toBeInTheDocument()
    expect(apiFetch.mock.calls[0][0]).toMatch(/\/api\/hosts\/2\/processes$/)
  })
  test('judges offline by the linked host, not the default one', async () => {
    useHosts.mockReturnValue(
      hostsState({
        hosts: [
          { id: 1, name: 'web-1', status: 'online' },
          { id: 2, name: 'db-1', status: 'offline' },
        ],
      })
    )
    respondWith(snapshot({ host_id: 2 }))

    render(<Processes />, { url: '/processes?host=2' })

    expect(await screen.findByTestId('processes-offline')).toBeInTheDocument()
  })

  test('says so when the host in the URL does not exist', async () => {
    respondWith(snapshot())

    render(<Processes />, { url: '/processes?host=999' })
    await findInTable('nginx')

    expect(screen.getByText(/host in this link was not found/i)).toBeInTheDocument()
    expect(apiFetch.mock.calls[0][0]).toMatch(/\/api\/hosts\/1\/processes$/)
  })

  test('remembers the filter and sort', async () => {
    respondWith(snapshot())

    const first = render(<Processes />)
    await findInTable('nginx')

    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'sleeping' } })
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'name' } })
    first.unmount()

    render(<Processes />)
    await findInTable('cron')

    expect(screen.getByLabelText('Filter by status')).toHaveValue('sleeping')
    expect(screen.getByLabelText('Sort by')).toHaveValue('name')
  })

  test('shows the detail fields of a process when its row is opened', async () => {
    respondWith(
      snapshot({
        processes: [
          {
            pid: 11,
            name: 'nginx',
            cpu: 5,
            memory: 120,
            status: 'running',
            ppid: 1,
            user: 'www-data',
            threads: 9,
            command: '/usr/sbin/nginx -g daemon off;',
          },
        ],
      })
    )

    render(<Processes />)
    await findInTable('nginx')

    const button = inTable().getByRole('button', { name: 'nginx' })

    expect(button).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(button)

    expect(button).toHaveAttribute('aria-expanded', 'true')

    const details = screen.getByTestId('process-details-11')

    expect(details).toHaveTextContent('www-data')
    expect(details).toHaveTextContent('/usr/sbin/nginx')
    expect(details).toHaveTextContent('Threads9')
  })

  test('groups by name and expands to the listed members', async () => {
    respondWith(
      snapshot({
        groups: [
          {
            name: 'chrome',
            count: 30,
            cpu: 41.5,
            memory: 3000,
            processes: [{ pid: 501, name: 'chrome', cpu: 3, memory: 200, status: 'sleeping' }],
          },
        ],
      })
    )

    render(<Processes />)
    await findInTable('nginx')

    fireEvent.click(screen.getByRole('button', { name: 'Group by name' }))

    expect(inTable().getByText('41.50%')).toBeInTheDocument()
    expect(inTable().getByText('30')).toBeInTheDocument()
    expect(inTable().queryByText('PID 501')).not.toBeInTheDocument()

    fireEvent.click(inTable().getByRole('button', { name: 'chrome' }))

    expect(inTable().getByText('PID 501')).toBeInTheDocument()
    expect(inTable().getByText(/29 more not listed/)).toBeInTheDocument()
  })

  test('cannot group when the agent sends no groups', async () => {
    respondWith(snapshot())

    render(<Processes />)
    await findInTable('nginx')

    expect(screen.getByRole('button', { name: 'Group by name' })).toBeDisabled()
  })

  test('fetches again when the live socket announces a new snapshot', async () => {
    startSession({ token: 't' })
    let onMessage
    useLiveSocket.mockImplementation((options) => {
      onMessage = options.onMessage

      return 'off'
    })
    respondWith(snapshot())

    render(<Processes />)
    await findInTable('nginx')
    expect(apiFetch).toHaveBeenCalledTimes(2)

    act(() => onMessage({ data: JSON.stringify({ type: 'processes', host_id: 1 }) }))

    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(3))
    expect(useLiveSocket.mock.calls.at(-1)[0].url).toMatch(/channel=processes$/)
  })
  describe('batched process sparklines', () => {
    test('loads one sparkline response for the host and renders per-process trends', async () => {
      apiFetch
        .mockResolvedValueOnce({
          ok: true,
          json: vi.fn().mockResolvedValue(snapshot()),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: vi.fn().mockResolvedValue({
            sparklines: [
              {
                pid: 11,
                samples: [
                  { cpu: 2, memory: 80 },
                  { cpu: 5, memory: 100 },
                  { cpu: 8, memory: 120 },
                ],
              },
              {
                pid: 22,
                samples: [
                  { cpu: 0, memory: 6 },
                  { cpu: 1, memory: 8 },
                ],
              },
            ],
          }),
        })

      render(<Processes />)

      expect(await screen.findByRole('img', {
        name: 'CPU sparkline for nginx (PID 11)',
      })).toBeInTheDocument()
      expect(screen.getByRole('img', {
        name: 'Memory sparkline for nginx (PID 11)',
      })).toBeInTheDocument()
      expect(screen.getByRole('img', {
        name: 'CPU sparkline for cron (PID 22)',
      })).toBeInTheDocument()

      await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2))
      expect(apiFetch.mock.calls[1][0]).toMatch(
        /\/api\/hosts\/1\/processes\/sparklines\?range=1h$/
      )
    })
  })
  describe('process history drill-down', () => {
    const historyResponse = (samples) => ({
      ok: true,
      json: vi.fn().mockResolvedValue({ samples }),
    })

    const sampleHistory = [
      {
        timestamp: '2026-12-03T08:00:00.000Z',
        cpu: 12.5,
        memory: 120,
      },
      {
        timestamp: '2026-12-03T08:01:00.000Z',
        cpu: 18.25,
        memory: 145,
      },
    ]

    const openNginx = async () => {
      const button = await inTable().findByRole('button', { name: 'nginx' })
      fireEvent.click(button)
      return button
    }

    test('renders CPU and memory charts and reloads when the range changes', async () => {
      apiFetch
        .mockResolvedValueOnce({
          ok: true,
          json: vi.fn().mockResolvedValue(snapshot({
            processes: [
              { pid: 11, name: 'nginx', cpu: 5, memory: 120, status: 'running' },
            ],
          })),
        })
        .mockResolvedValueOnce({ ok: true, json: vi.fn().mockResolvedValue({ sparklines: [] }) })
        .mockResolvedValueOnce(historyResponse(sampleHistory))
        .mockResolvedValueOnce(historyResponse(sampleHistory))

      render(<Processes />)
      await openNginx()

      expect(await screen.findByRole('img', { name: 'CPU usage trend' })).toBeInTheDocument()
      expect(screen.getByRole('img', { name: 'Memory usage trend' })).toBeInTheDocument()
      expect(screen.getByText('18.25 %')).toBeInTheDocument()
      expect(apiFetch.mock.calls[2][0]).toMatch(
        /\/api\/hosts\/1\/processes\/history\?range=1h&pid=11$/
      )

      fireEvent.change(screen.getByLabelText('Process history range'), {
        target: { value: '6h' },
      })

      await waitFor(() => {
        expect(apiFetch).toHaveBeenCalledTimes(4)
      })

      expect(apiFetch.mock.calls[3][0]).toMatch(
        /\/api\/hosts\/1\/processes\/history\?range=6h&pid=11$/
      )
      expect(screen.getByLabelText('Process history range')).toHaveValue('6h')
    })

    test('breaks the history line where no data was recorded', async () => {
      const withGap = [
        { timestamp: '2026-12-03T08:00:00.000Z', cpu: 10, memory: 100 },
        { timestamp: '2026-12-03T08:00:30.000Z', cpu: 11, memory: 101 },
        { timestamp: '2026-12-03T10:00:00.000Z', cpu: 12, memory: 102 },
        { timestamp: '2026-12-03T10:00:30.000Z', cpu: 13, memory: 103 },
      ]

      apiFetch
        .mockResolvedValueOnce({
          ok: true,
          json: vi.fn().mockResolvedValue(snapshot({
            processes: [
              { pid: 11, name: 'nginx', cpu: 5, memory: 120, status: 'running' },
            ],
          })),
        })
        .mockResolvedValueOnce({ ok: true, json: vi.fn().mockResolvedValue({ sparklines: [] }) })
        .mockResolvedValueOnce(historyResponse(withGap))

      render(<Processes />)
      await openNginx()

      await screen.findByRole('img', { name: 'CPU usage trend' })

      // two runs for CPU and two for memory, not one line across the gap
      expect(screen.getAllByTestId('history-line')).toHaveLength(4)
      expect(
        screen.getAllByText('Breaks in the line are periods with no recorded data.')
      ).toHaveLength(2)
    })

    test('shows an empty state when no history samples exist', async () => {
      apiFetch
        .mockResolvedValueOnce({
          ok: true,
          json: vi.fn().mockResolvedValue(snapshot({
            processes: [
              { pid: 11, name: 'nginx', cpu: 5, memory: 120, status: 'running' },
            ],
          })),
        })
        .mockResolvedValueOnce({ ok: true, json: vi.fn().mockResolvedValue({ sparklines: [] }) })
        .mockResolvedValueOnce(historyResponse([]))

      render(<Processes />)
      await openNginx()

      expect(
        await screen.findByText('No history recorded for this process in the selected range.')
      ).toBeInTheDocument()
    })

    test('shows an error when the history API fails', async () => {
      apiFetch
        .mockResolvedValueOnce({
          ok: true,
          json: vi.fn().mockResolvedValue(snapshot({
            processes: [
              { pid: 11, name: 'nginx', cpu: 5, memory: 120, status: 'running' },
            ],
          })),
        })
        .mockResolvedValueOnce({ ok: true, json: vi.fn().mockResolvedValue({ sparklines: [] }) })
        .mockResolvedValueOnce({
          ok: false,
          status: 500,
          json: vi.fn(),
        })

      render(<Processes />)
      await openNginx()

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Unable to load process history.'
      )
    })

    test('shows a loading state while history is being fetched', async () => {
      let resolveHistory
      const pendingHistory = new Promise((resolve) => {
        resolveHistory = resolve
      })

      apiFetch
        .mockResolvedValueOnce({
          ok: true,
          json: vi.fn().mockResolvedValue(snapshot({
            processes: [
              { pid: 11, name: 'nginx', cpu: 5, memory: 120, status: 'running' },
            ],
          })),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: vi.fn().mockResolvedValue({ sparklines: [] }),
        })
        .mockReturnValueOnce(pendingHistory)

      render(<Processes />)
      await openNginx()

      expect(await screen.findByRole('status')).toHaveTextContent(
        'Loading process history...'
      )

      await act(async () => {
        resolveHistory(historyResponse([]))
      })

      expect(
        await screen.findByText('No history recorded for this process in the selected range.')
      ).toBeInTheDocument()
    })
  })
})
