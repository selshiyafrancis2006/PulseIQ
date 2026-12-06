import { formatThreshold, summarizeThresholds } from '../../utils/ruleStats'

export default function AlertRulesStats({ rules = [] }) {
  const activeRules = rules.filter((rule) => rule.is_active).length
  const inactiveRules = rules.length - activeRules

  // One value per unit, so percentages, milliseconds and KB/s are never mixed.
  const groups = summarizeThresholds(rules)
  const describe = (pick) => {
    if (groups.length === 0) return { value: '—', detail: '' }

    const [first, ...others] = groups

    return {
      value: formatThreshold(pick(first), first.unit),
      detail: others.map((g) => formatThreshold(pick(g), g.unit)).join(' · ')
    }
  }

  const highest = describe((group) => group.highest)
  const average = describe((group) => group.average)

  const stats = [
    { title: 'Active Rules', value: activeRules },
    { title: 'Disabled Rules', value: inactiveRules },
    { title: 'Highest Threshold', ...highest },
    { title: 'Average Threshold', ...average }
  ]

  return (
    <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-8">
      {stats.map((stat) => (
        <div
          key={stat.title}
          className="bg-[#1a1a1a] border border-[#2a2a2a] rounded-xl p-5"
        >
          <p className="text-sm text-gray-400">{stat.title}</p>
          <p className="text-3xl font-bold mt-2 text-emerald-400">{stat.value}</p>
          {stat.detail && (
            <p className="text-xs text-gray-400 mt-1">{stat.detail}</p>
          )}
        </div>
      ))}
    </div>
  )
}
