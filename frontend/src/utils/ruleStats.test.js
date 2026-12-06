import { describe, expect, it } from 'vitest'
import { formatThreshold, summarizeThresholds } from './ruleStats'

describe('summarizeThresholds', () => {
  it('keeps units apart instead of mixing ms with %', () => {
    const groups = summarizeThresholds([
      { metric_name: 'cpu_usage', threshold: 80 },
      { metric_name: 'disk_usage', threshold: 90 },
      { metric_name: 'apm_p95_ms', threshold: 1000 },
      { metric_name: 'network_in', threshold: 500 }
    ])

    expect(groups.map((g) => g.unit)).toEqual(['%', 'KB/s', 'ms'])
    expect(groups[0]).toMatchObject({ highest: 90, average: 85, count: 2 })
    expect(groups[2]).toMatchObject({ highest: 1000 })
  })

  it('returns nothing for no rules', () => {
    expect(summarizeThresholds([])).toEqual([])
  })

  it('formats by unit', () => {
    expect(formatThreshold(90, '%')).toBe('90%')
    expect(formatThreshold(1000, 'ms')).toBe('1000 ms')
    expect(formatThreshold(1.5, '')).toBe('1.5')
    expect(formatThreshold(72.456, '%')).toBe('72.46%')
  })
})
