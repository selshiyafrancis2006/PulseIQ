import { useEffect, useState } from 'react'
import { apiFetch } from '../../utils/apiFetch'
import { API_BASE_URL } from '../../config/api'

const RANGES = ['1m', '5m', '15m', '1h', '6h', '24h', '3d', '7d']
const POLL_MS = 15000

export default function LogCountWidget({ severity, timeRange }) {

  const range = RANGES.includes(timeRange) ? timeRange : '1h'
  const key = `${severity}|${range}`
  const [result, setResult] = useState({ key: null, count: null })

  useEffect(() => {

    const controller = new AbortController()
    let timer = null

    const fetchCount = async () => {
      try {
        const params = new URLSearchParams({ range, level: severity || 'ALL' })
        const res = await apiFetch(`${API_BASE_URL}/api/logs/count?${params}`, {
          signal: controller.signal
        })

        if (!res.ok) throw new Error(`Log count failed: ${res.status}`)

        const { count } = await res.json()

        if (!controller.signal.aborted) setResult({ key, count })
      } catch (err) {
        if (controller.signal.aborted) return

        console.error('Widget failed to fetch logs:', err)
        // Keep the last good number for the same filters.
        setResult((previous) =>
          previous.key === key ? previous : { key, count: null }
        )
      }

      timer = setTimeout(fetchCount, POLL_MS)
    }

    fetchCount()

    return () => {
      controller.abort()
      clearTimeout(timer)
    }

  }, [key, range, severity])

  const loading = result.key !== key
  const count = result.count ?? '-'

  const severityColor = {
    ERROR: 'text-red-400',
    WARN: 'text-yellow-400',
    INFO: 'text-emerald-400',
    ALL: 'text-white'
  }[severity] || 'text-white'

  return (
    <div className="h-full flex flex-col justify-center items-center p-4 text-center">
      <p className="text-sm text-white mb-2">
        {severity === 'ALL' ? 'All Logs' : `${severity} Logs`}
      </p>
      {loading ? (
        <div className="h-10 w-16 bg-[#2a2a2a] rounded animate-pulse" />
      ) : (
        <p className={`text-4xl font-bold ${severityColor}`}>
          {count}
        </p>
      )}
    </div>
  )
}