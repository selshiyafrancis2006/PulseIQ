import { useEffect, useRef, useState } from 'react'
import { apiFetch } from '../utils/apiFetch'
import { API_BASE_URL } from '../config/api'

// Per-process trends of one host over `range` (1h, 6h or 24h).
//
// `refreshKey` is anything that changes when new data is available (the
// snapshot time). A change reloads quietly: the old trends stay on screen
// until the new ones arrive. A different host or range starts from scratch.
export default function useHostProcessSparklines(
  hostId,
  enabled = true,
  range = '1h',
  refreshKey = null
) {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(false)
  const scopeRef = useRef(null)

  useEffect(() => {
    if (hostId == null || !enabled) {
      scopeRef.current = null
      setData(null)
      setError(null)
      setLoading(false)
      return undefined
    }

    const controller = new AbortController()
    let active = true
    const scope = `${hostId}:${range}`
    const isNewScope = scopeRef.current !== scope

    scopeRef.current = scope

    if (isNewScope) {
      setData(null)
      setLoading(true)
    }

    setError(null)

    async function loadSparklines() {
      try {
        const response = await apiFetch(
          `${API_BASE_URL}/api/hosts/${hostId}/processes/sparklines?range=${encodeURIComponent(range)}`,
          { signal: controller.signal }
        )

        if (!response.ok) throw new Error(`Request failed (${response.status})`)

        const body = await response.json()
        if (active) setData(body)
      } catch (err) {
        if (active && err.name !== 'AbortError') setError(err)
      } finally {
        if (active) setLoading(false)
      }
    }

    loadSparklines()

    return () => {
      active = false
      controller.abort()
    }
  }, [hostId, enabled, range, refreshKey])

  return { data, error, loading }
}
