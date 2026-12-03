import { useEffect, useState } from 'react'
import { apiFetch } from '../utils/apiFetch'
import { API_BASE_URL } from '../config/api'

export default function useHostProcessEvents(hostId, range = '24h', limit = 20, enabled = true) {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (hostId == null || !enabled) {
      setData(null)
      setError(null)
      setLoading(false)
      return undefined
    }

    const controller = new AbortController()
    let active = true
    const params = new URLSearchParams({ range, limit: String(limit) })

    setData(null)
    setError(null)
    setLoading(true)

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
  }, [hostId, range, limit, enabled])

  return { data, error, loading }
}