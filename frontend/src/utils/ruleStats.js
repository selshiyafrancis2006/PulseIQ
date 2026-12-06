import { METRICS } from '../config/metricNames'

// Thresholds only make sense next to thresholds in the same unit: 90 (%) and
// 1000 (ms) cannot be averaged or compared. Groups come back with percent
// first, then the other units alphabetically.
export function formatThreshold(value, unit) {
  const number = Math.round(Number(value) * 100) / 100

  if (!unit) return String(number)
  return unit === '%' ? `${number}%` : `${number} ${unit}`
}

export function summarizeThresholds(rules = []) {
  const groups = new Map()

  for (const rule of rules) {
    const threshold = Number(rule.threshold)

    if (!Number.isFinite(threshold)) continue

    const unit = METRICS[rule.metric_name]?.unit ?? ''
    const group = groups.get(unit) || { unit, count: 0, sum: 0, highest: -Infinity }

    group.count += 1
    group.sum += threshold
    group.highest = Math.max(group.highest, threshold)
    groups.set(unit, group)
  }

  return [...groups.values()]
    .map((group) => ({
      unit: group.unit,
      count: group.count,
      highest: group.highest,
      average: group.sum / group.count
    }))
    .sort((a, b) => {
      if (a.unit === '%') return -1
      if (b.unit === '%') return 1
      return a.unit.localeCompare(b.unit)
    })
}
