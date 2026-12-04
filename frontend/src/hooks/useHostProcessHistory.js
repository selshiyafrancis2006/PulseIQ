import { useEffect, useRef, useState } from 'react'
import { apiFetch } from '../utils/apiFetch'
import { API_BASE_URL } from '../config/api'

export default function useHostProcessHistory(
  hostId,
  pid,
  range = '1h',
  enabled = true,
  startedAt = null,
  refreshKey = null
) {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(false)
  const scopeRef = useRef(null)

  useEffect(() => {
    if (hostId == null || pid == null || !enabled) {
      scopeRef.current = null
      setData(null)
      setError(null)
      setLoading(false)
      return undefined
    }

    const controller = new AbortController()
    let active = true

    const params = new URLSearchParams({
      range,
      pid: String(pid),
    })

    if (startedAt) params.set('started_at', startedAt)

    const scope = `${hostId}:${pid}:${range}:${startedAt ?? ''}`

    if (scopeRef.current !== scope) {
      setData(null)
      setLoading(true)
    }

    scopeRef.current = scope
    setError(null)

    async function loadHistory() {
      try {
        const response = await apiFetch(
          `${API_BASE_URL}/api/hosts/${hostId}/processes/history?${params}`,
          { signal: controller.signal }
        )

        if (!response.ok) {
          throw new Error(`Request failed (${response.status})`)
        }

        const body = await response.json()

        if (active) setData(body)
      } catch (err) {
        if (active && err.name !== 'AbortError') {
          setError(err)
        }
      } finally {
        if (active) setLoading(false)
      }
    }

    loadHistory()

    return () => {
      active = false
      controller.abort()
    }
  }, [hostId, pid, range, enabled, startedAt, refreshKey])

  return { data, error, loading }
}
