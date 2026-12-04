import { useEffect, useRef, useState } from 'react'
import { apiFetch } from '../utils/apiFetch'
import { API_BASE_URL } from '../config/api'

// `refreshKey` changes when new data may be available; the list is then reloaded
// quietly, without clearing what is shown.
export default function useHostProcessEvents(
  hostId,
  range = '24h',
  limit = 20,
  enabled = true,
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
    const params = new URLSearchParams({ range, limit: String(limit) })

    const scope = `${hostId}:${range}:${limit}`

    if (scopeRef.current !== scope) {
      setData(null)
      setLoading(true)
    }

    scopeRef.current = scope
    setError(null)

    async function loadEvents() {
      try {
        const response = await apiFetch(
          `${API_BASE_URL}/api/hosts/${hostId}/processes/events?${params}`,
          { signal: controller.signal }
        )

        if (!response.ok) {
          throw new Error(`Request failed (${response.status})`)
        }

        const body = await response.json()
        if (active) setData(body)
      } catch (err) {
        if (active && err.name !== 'AbortError') setError(err)
      } finally {
        if (active) setLoading(false)
      }
    }

    loadEvents()

    return () => {
      active = false
      controller.abort()
    }
  }, [hostId, range, limit, enabled, refreshKey])

  return { data, error, loading }
}