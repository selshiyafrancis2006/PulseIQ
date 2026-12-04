import { describe, expect, test } from 'vitest'
import {
  buildHistorySeries,
  DEFAULT_REPORT_INTERVAL_MS,
  DEFAULT_VIEW,
  VIEW_STORAGE_KEY,
  getPollIntervalMs,
  loadView,
  saveView,
  STATE_META,
  STATE_ORDER,
  ariaSortFor,
  formatDuration,
  getProcessState,
  getReportIntervalMs,
  getStaleAfterMs,
  isSnapshotStale,
  nextSort,
  sortProcesses,
} from './processes'

const proc = (pid, name, cpu, memory) => ({ pid, name, cpu, memory })

describe('getProcessState', () => {
  test('returns a known state and treats anything else as unknown', () => {
    expect(getProcessState({ status: 'running' })).toBe('running')
    expect(getProcessState({ status: 'Running' })).toBe('unknown')
    expect(getProcessState({ status: 'banana' })).toBe('unknown')
    expect(getProcessState({})).toBe('unknown')
    expect(getProcessState(undefined)).toBe('unknown')
  })

  test('every state has a label and its own colour', () => {
    const badges = STATE_ORDER.map((state) => STATE_META[state].badge)

    expect(new Set(badges).size).toBe(STATE_ORDER.length)
    for (const state of STATE_ORDER) {
      expect(STATE_META[state].label).toBeTruthy()
    }
  })
})

describe('sortProcesses', () => {
  const list = [proc(3, 'b', 10, 5), proc(1, 'A', 50, 1), proc(2, 'c', 10, 9)]

  test('sorts numbers in either direction', () => {
    expect(sortProcesses(list, 'cpu', 'desc').map((p) => p.pid)).toEqual([1, 2, 3])
    expect(sortProcesses(list, 'memory', 'asc').map((p) => p.pid)).toEqual([1, 3, 2])
  })

  test('sorts names ignoring case, and PIDs numerically', () => {
    expect(sortProcesses(list, 'name', 'asc').map((p) => p.name)).toEqual(['A', 'b', 'c'])
    expect(sortProcesses(list, 'pid', 'desc').map((p) => p.pid)).toEqual([3, 2, 1])
  })

  test('breaks ties by PID in both directions', () => {
    expect(sortProcesses(list, 'cpu', 'asc').map((p) => p.pid)).toEqual([2, 3, 1])
    expect(sortProcesses(list, 'cpu', 'desc').map((p) => p.pid)).toEqual([1, 2, 3])
  })

  test('treats missing numbers as 0, falls back to CPU for a bad key, and does not mutate', () => {
    const rough = [proc(1, 'x', undefined, null), proc(2, 'y', 3, 1)]
    const copy = [...rough]

    expect(sortProcesses(rough, 'cpu', 'desc').map((p) => p.pid)).toEqual([2, 1])
    expect(sortProcesses(rough, 'nope', 'desc').map((p) => p.pid)).toEqual([2, 1])
    expect(rough).toEqual(copy)
  })
})

describe('nextSort and ariaSortFor', () => {
  test('clicking the active column reverses it', () => {
    expect(nextSort({ key: 'cpu', direction: 'desc' }, 'cpu')).toEqual({
      key: 'cpu',
      direction: 'asc',
    })
    expect(nextSort({ key: 'cpu', direction: 'asc' }, 'cpu')).toEqual({
      key: 'cpu',
      direction: 'desc',
    })
  })

  test('another column starts in its natural direction', () => {
    expect(nextSort({ key: 'cpu', direction: 'asc' }, 'memory').direction).toBe('desc')
    expect(nextSort({ key: 'cpu', direction: 'desc' }, 'name').direction).toBe('asc')
    expect(nextSort({ key: 'cpu', direction: 'desc' }, 'pid').direction).toBe('asc')
  })

  test('aria-sort names the direction of the sorted column only', () => {
    expect(ariaSortFor({ key: 'cpu', direction: 'desc' }, 'cpu')).toBe('descending')
    expect(ariaSortFor({ key: 'cpu', direction: 'asc' }, 'cpu')).toBe('ascending')
    expect(ariaSortFor({ key: 'cpu', direction: 'asc' }, 'memory')).toBe('none')
  })
})

describe('staleness', () => {
  const now = Date.parse('2026-12-02T10:00:00Z')
  const ago = (ms) => new Date(now - ms).toISOString()

  test('uses the reported interval, or 30 seconds when there is none', () => {
    expect(getReportIntervalMs(10000)).toBe(10000)
    expect(getReportIntervalMs(null)).toBe(DEFAULT_REPORT_INTERVAL_MS)
    expect(getReportIntervalMs(0)).toBe(DEFAULT_REPORT_INTERVAL_MS)
    expect(getReportIntervalMs('x')).toBe(DEFAULT_REPORT_INTERVAL_MS)
  })

  test('is stale after three intervals', () => {
    expect(getStaleAfterMs(30000)).toBe(90000)
    expect(isSnapshotStale(ago(89000), 30000, now)).toBe(false)
    expect(isSnapshotStale(ago(91000), 30000, now)).toBe(true)
    expect(isSnapshotStale(ago(91000), 60000, now)).toBe(false)
    expect(isSnapshotStale(ago(181000), 60000, now)).toBe(true)
  })

  test('a missing or invalid time is never stale', () => {
    expect(isSnapshotStale(null, 30000, now)).toBe(false)
    expect(isSnapshotStale('nope', 30000, now)).toBe(false)
  })

  test('formats the threshold in seconds or minutes', () => {
    expect(formatDuration(30000)).toBe('30 seconds')
    expect(formatDuration(90000)).toBe('90 seconds')
    expect(formatDuration(180000)).toBe('3 minutes')
  })
})

describe('polling and the saved view', () => {
  test('polls at the agent interval, and rarely while live', () => {
    expect(getPollIntervalMs(30000, false)).toBe(30000)
    expect(getPollIntervalMs(null, false)).toBe(DEFAULT_REPORT_INTERVAL_MS)
    expect(getPollIntervalMs(30000, true)).toBe(60000)
    expect(getPollIntervalMs(120000, true)).toBe(120000)
  })

  test('restores a saved view and ignores bad values', () => {
    const view = { sort: { key: 'name', direction: 'asc' }, status: 'idle', grouped: true }

    saveView(view)
    expect(loadView()).toEqual(view)

    localStorage.setItem(VIEW_STORAGE_KEY, '{"sort":{"key":"x"},"status":"y","grouped":"yes"}')
    expect(loadView()).toEqual(DEFAULT_VIEW)

    localStorage.setItem(VIEW_STORAGE_KEY, 'not json')
    expect(loadView()).toEqual(DEFAULT_VIEW)
    localStorage.clear()
  })
})

describe('buildHistorySeries', () => {
  const at = (seconds, extra = {}) => ({
    timestamp: new Date(Date.UTC(2026, 11, 3, 0, 0, 0) + seconds * 1000).toISOString(),
    cpu: 1,
    ...extra,
  })

  test('keeps one run when samples arrive at the usual pace', () => {
    const series = buildHistorySeries([at(0), at(30), at(60), at(90)], 'cpu')

    expect(series.segments).toHaveLength(1)
    expect(series.segments[0]).toHaveLength(4)
  })

  test('starts a new run where data is missing', () => {
    const series = buildHistorySeries(
      [at(0), at(30), at(60), at(3600), at(3630)],
      'cpu'
    )

    expect(series.segments.map((run) => run.length)).toEqual([3, 2])
  })

  test('puts points by time, not by their order', () => {
    const series = buildHistorySeries([at(0), at(30), at(60), at(86400)], 'cpu', 300)
    const [first, second, third, last] = series.points.map((point) => point.time)

    expect(second - first).toBe(30000)
    expect(third - second).toBe(30000)
    expect(last - third).toBe(86340000)
  })

  test('judges hourly rollups against an hour, not the raw step', () => {
    const hourly = (seconds) => at(seconds, { source: 'hourly' })
    const series = buildHistorySeries(
      [hourly(0), hourly(3600), hourly(7200), at(10800, { source: 'raw' }), at(11100, { source: 'raw' })],
      'cpu',
      300
    )

    expect(series.segments).toHaveLength(1)
  })

  test('sorts samples and ignores ones without a valid time', () => {
    const series = buildHistorySeries(
      [at(60), { timestamp: 'nope', cpu: 5 }, at(0)],
      'cpu'
    )

    expect(series.points.map((point) => point.time)).toEqual([
      Date.parse(at(0).timestamp),
      Date.parse(at(60).timestamp),
    ])
  })

  test('returns nothing for no samples', () => {
    expect(buildHistorySeries([], 'cpu').segments).toEqual([])
    expect(buildHistorySeries(undefined, 'cpu').points).toEqual([])
  })
})
