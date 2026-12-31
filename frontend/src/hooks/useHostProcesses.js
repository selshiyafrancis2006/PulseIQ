import { isSignedIn } from '../utils/session';
import { useEffect, useState } from 'react'
import { apiFetch } from '../utils/apiFetch'
import { API_BASE_URL, WS_URL } from '../config/api'
import { getPollIntervalMs } from '../utils/processes'
import useLiveSocket from './useLiveSocket'
import usePageVisible from './usePageVisible'
import usePolledResource from './usePolledResource'

// The latest process snapshot of one host. The backend sends a notice over the
// WebSocket when a new snapshot arrives; polling at the agent's own interval
// covers the time the socket is not connected.
export default function useHostProcesses(hostId) {
  const visible = usePageVisible()
  const [live, setLive] = useState(false)
  const [reportIntervalMs, setReportIntervalMs] = useState(null)

  const { data, error, loading, refetch } = usePolledResource(
    async (signal) => {
      const res = await apiFetch(`${API_BASE_URL}/api/hosts/${hostId}/processes`, {
        signal,
      })

      if (!res.ok) {
        throw new Error(`Request failed (${res.status})`)
      }

      const body = await res.json()

      setReportIntervalMs(body.interval_ms ?? null)

      return body
    },
    {
      key: hostId ?? null,
      enabled: Boolean(hostId),
      intervalMs: getPollIntervalMs(reportIntervalMs, live),
    }
  )

  const canListen = Boolean(hostId) && isSignedIn()

  const liveStatus = useLiveSocket({
    url: canListen
      ? `${WS_URL}?host_id=${encodeURIComponent(hostId)}&channel=processes`
      : null,
    paused: !visible,
    onMessage: (event) => {
      try {
        const message = JSON.parse(event.data)

        if (message?.type === 'processes' && message.host_id === hostId) {
          refetch()
        }
      } catch {
        // not a message for this page
      }
    },
  })

  useEffect(() => {
    setLive(liveStatus === 'live')
  }, [liveStatus])

  return { data, error, loading, live: liveStatus === 'live' }
}
