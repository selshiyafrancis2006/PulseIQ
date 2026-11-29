import { describe, expect, test } from 'vitest'
import { buildWaterfall } from './spanTree'

const span = (id, parent, start, duration, extra = {}) => ({
  span_id: id,
  parent_id: parent,
  kind: 'custom',
  name: id,
  start_offset_ms: start,
  duration_ms: duration,
  status: 'ok',
  ...extra
})

describe('buildWaterfall', () => {
  test('returns an empty waterfall for no spans', () => {
    expect(buildWaterfall([], 50)).toEqual({ rows: [], totalMs: 50 })
    expect(buildWaterfall(null).rows).toEqual([])
  })

  test('orders children under their parent with depth and percentages', () => {
    const { rows, totalMs } = buildWaterfall([
      span('child-b', 'root', 60, 20),
      span('root', null, 0, 100),
      span('child-a', 'root', 10, 30),
      span('grandchild', 'child-a', 15, 10)
    ])

    expect(totalMs).toBe(100)
    expect(rows.map((r) => [r.span_id, r.depth])).toEqual([
      ['root', 0],
      ['child-a', 1],
      ['grandchild', 2],
      ['child-b', 1]
    ])
    expect(rows[1].leftPct).toBe(10)
    expect(rows[1].widthPct).toBe(30)
  })

  test('a parent missing from the trace makes the span a root', () => {
    const { rows } = buildWaterfall([span('root', 'upstream-span', 0, 50)])

    expect(rows).toHaveLength(1)
    expect(rows[0].depth).toBe(0)
  })

  test('uses the trace duration when it is longer than every span', () => {
    const { totalMs, rows } = buildWaterfall([span('root', null, 0, 40)], 200)

    expect(totalMs).toBe(200)
    expect(rows[0].widthPct).toBe(20)
  })

  test('tiny spans stay visible and cycles do not loop forever', () => {
    const { rows } = buildWaterfall([
      span('a', 'b', 0, 0),
      span('b', 'a', 0, 100)
    ])

    expect(rows).toHaveLength(2)
    expect(rows.every((r) => r.widthPct >= 0.5)).toBe(true)
  })
})
