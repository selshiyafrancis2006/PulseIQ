import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { apiFetch } from '../utils/apiFetch'
import { Line } from 'react-chartjs-2'
import useHosts from '../hooks/useHosts'
import GettingStarted from '../components/GettingStarted'
import LoadError from '../components/LoadError'
import HostSelector from '../components/shared/hostSelector'
import { formatMemory, formatUptime } from '../utils/hostStatus'
import { API_BASE_URL, WS_URL } from '../config/api'
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Title,
  Tooltip,
  Legend
} from 'chart.js'
import { formatDateTime, formatTime } from "../utils/dateTime";

ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Title,
  Tooltip,
  Legend
)

const MAX_POINTS = 100

// A sample older than this no longer describes the host.
const STALE_MS = 2 * 60 * 1000

const sampleTime = sample => {
  const value = new Date(sample?.collected_at || sample?.timestamp).getTime()
  return Number.isFinite(value) ? value : null
}

export default function App() {

  const [metrics, setMetrics] = useState([])
  const [latest, setLatest] = useState(null)
  const [alerts, setAlerts] = useState([])
  const [connected, setConnected] = useState(false)
  // The newest stored sample, so the cards have values before (or without) a live one
  const [stored, setStored] = useState({ hostId: null, sample: null })
  const [now, setNow] = useState(() => Date.now())
  const [timeRange, setTimeRange] = useState('1m')
  const [systemInfo, setSystemInfo] = useState(null)
  const {
    hosts, selectedHostId, setSelectedHostId,
    loading: hostsLoading, error: hostsError, refetch: refetchHosts
  } = useHosts()

  const navigate = useNavigate()
  const wsRef = useRef(null)

  /* =========================
     WEBSOCKET LIVE STREAM
  ========================= */
  useEffect(() => {

    if (!selectedHostId) {
      return;
    }

    let socket;
    let reconnectTimer;

    // FIX: Extracted into a function to allow auto-reconnect
    const connect = () => {

      const token = localStorage.getItem('token');
      if (!token) {
        console.warn('No auth token found - skipping WebSocket connection');
        return;
      }
      socket = new WebSocket(
        `${WS_URL}?token=${encodeURIComponent(token)}&host_id=${selectedHostId}`
      );
      wsRef.current = socket;

      socket.onopen = () => {
        console.log('WebSocket connected');
        setConnected(true);
      };

      // FIX: Wrapped JSON.parse in try/catch to handle malformed data
      socket.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);

          if (Array.isArray(data)) {
            setMetrics(data.reverse());
          } else {
            setLatest(data);
            setMetrics(prev => [
              ...prev.slice(-(MAX_POINTS - 1)),
              data
            ]);
            setNow(Date.now());
          }
        } catch {
  console.error('Failed to parse WebSocket message:', event.data);
}
      };

      // FIX: Log useful details instead of the raw Event object
      socket.onerror = () => {
        console.error(`WebSocket error - could not reach ${WS_URL}`);
      };

      // FIX: Auto-reconnect after 3 seconds on disconnect - but only for
      // transient failures. Auth/ownership rejections won't fix themselves
      // by retrying, so those are handled separately instead of looping.
      socket.onclose = (event) => {
        console.warn(`WebSocket closed (code: ${event.code})`);
        setConnected(false);

        // Invalid/missing/expired token - same handling as a REST 401:
        // clear it and send the user back to log in.
        if (event.code === 4401) {
          localStorage.removeItem('token');
          if (window.location.pathname !== '/login') {
            navigate('/login');
          }
          return;
        }

        // Token is valid, but this host isn't (or no longer is) owned by
        // this account - retrying changes nothing, so stop.
        if (event.code === 4403) {
          console.error('WebSocket rejected: host not found or not owned by this account.');
          return;
        }

        // Missing/invalid host_id - shouldn't happen given the
        // selectedHostId guard above, but fail safe rather than loop.
        if (event.code === 4400) {
          console.error('WebSocket rejected: missing or invalid host_id.');
          return;
        }

        // Anything else (server restart, network blip, etc.) - retry.
        reconnectTimer = setTimeout(connect, 3000);
      };

    };

    // Reset stale data from a previous host before the new stream arrives
    setMetrics([]);
    setLatest(null);
    setConnected(false);

    reconnectTimer = setTimeout(connect, 1000);

    return () => {
      clearTimeout(reconnectTimer);
      socket?.close();
    };

  }, [selectedHostId, navigate]);

    /* =========================
     HISTORICAL METRICS
  ========================= */

  useEffect(() => {
    if (!selectedHostId) {
      return;
    }

    const fetchMetrics = async () => {
      try {
        const res = await apiFetch(
          `${API_BASE_URL}/api/metrics?range=${timeRange}&host_id=${selectedHostId}`
        );

        if (!res.ok) {
          throw new Error(`Request failed (${res.status})`);
        }

        const data = await res.json();
        setMetrics(Array.isArray(data) ? data : []);
      } catch (err) {
        console.error('Failed to fetch metrics:', err);
      }
    };

    fetchMetrics();
  }, [timeRange, selectedHostId]);

  /* =========================
     LAST STORED SAMPLE
  ========================= */

  useEffect(() => {
    if (!selectedHostId) {
      return
    }

    let active = true

    const fetchLatest = async () => {
      let sample = null

      try {
        const res = await apiFetch(
          `${API_BASE_URL}/api/metrics/latest?host_id=${selectedHostId}`
        )

        if (!res.ok) {
          throw new Error(`Request failed (${res.status})`)
        }

        sample = await res.json()
      } catch (err) {
        console.error('Failed to fetch the latest sample:', err)
      }

      if (active) {
        setStored({ hostId: selectedHostId, sample })
        setNow(Date.now())
      }
    }

    fetchLatest()

    return () => {
      active = false
    }
  }, [selectedHostId])

  // Lets the values turn stale when a host stops reporting
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10000)
    return () => clearInterval(timer)
  }, [])

  /* =========================
     ALERTS FETCH
  ========================= */

  useEffect(() => {

    if (!selectedHostId) {
      setAlerts([])
      return
    }

    let active = true

    const fetchAlerts = async () => {

      try {

        const res = await apiFetch(
          `${API_BASE_URL}/api/alerts?host_id=${selectedHostId}`
        )

        if (!res.ok) {
          throw new Error(`Request failed (${res.status})`)
        }

        const data = await res.json()

        if (active) setAlerts(Array.isArray(data) ? data : [])

      } catch (err) {

        console.error(
          'Failed to fetch alerts:',
          err
        )

      }

    }

    fetchAlerts()

    const interval = setInterval(
      fetchAlerts,
      10000
    )

    return () => {
      active = false
      clearInterval(interval)
    }

  }, [selectedHostId])

  /* =========================
     SYSTEM INFO
  ========================= */

  useEffect(() => {

    if (!selectedHostId) {
      setSystemInfo(null)
      return
    }

    let active = true

    const fetchSystemInfo = async () => {

      try {

        const res = await apiFetch(
          `${API_BASE_URL}/api/hosts/${selectedHostId}`
        )

        if (!res.ok) {
          throw new Error(`Request failed (${res.status})`)
        }

        const data = await res.json()

        if (active) setSystemInfo(data)

      } catch (err) {

        console.error(
          'Failed to fetch system info:',
          err
        )

        if (active) setSystemInfo(null)

      }

    }

    fetchSystemInfo()

    return () => {
      active = false
    }

  }, [selectedHostId])

  /* =========================
     CHART DATA
  ========================= */

  const labels = metrics.map(metric =>
    formatTime(metric.timestamp, undefined, {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      })
  )

  const chartData = (key, color) => ({

    labels,

    datasets: [
      {
        label: key,

        data: metrics.map(m =>
          parseFloat(m[key])
        ),

        borderColor: color,
        backgroundColor: color + '22',

        borderWidth: 2,
        pointRadius: 3,
        tension: 0.4,
        fill: true,
      }
    ]

  })

  const chartOptions = {

    responsive: true,
    animation: false,

    scales: {

      y: {

        beginAtZero: true,

        grid: {
          color: '#2a2a2a'
        },

        ticks: {
          color: '#888'
        }

      },

      x: {

        grid: {
          color: '#2a2a2a'
        },

        ticks: {
          color: '#888'
        }

      }

    },

    plugins: {

      legend: {
        display: false
      }

    }

  }

  /* =========================
     HELPERS
  ========================= */

  const getSystemHealth = (
    cpu,
    memory
  ) => {

    if (cpu > 90 || memory > 90) {

      return {
        label: 'Critical',
        color: 'text-red-500',
        icon: '\u{1F534}'
      }

    }

    if (cpu > 75 || memory > 75) {

      return {
        label: 'Warning',
        color: 'text-yellow-400',
        icon: '\u{1F7E1}'
      }

    }

    return {
      label: 'Healthy',
      color: 'text-green-500',
      icon: '\u{1F7E2}'
    }

  }

  const loaded = stored.hostId === selectedHostId
  const storedSample = loaded ? stored.sample : null

  // Whichever valid sample is newer: a live sample or the stored one
  const latestTime = sampleTime(latest)
  const storedTime = sampleTime(storedSample)

  const current =
    latest && (
      storedTime === null ||
      (latestTime !== null && latestTime >= storedTime)
    )
      ? latest
      : storedSample

  const currentTime = sampleTime(current)
  const stale = current && (
    currentTime === null || now - currentTime > STALE_MS
  )

  const health = current && !stale
    ? getSystemHealth(
        current.cpu_usage,
        current.memory_usage
      )
    : !current && !loaded && hosts.length > 0
      ? {
          label: 'Loading...',
          color: 'text-gray-400',
          icon: '\u23F3'
        }
      : {
          label: stale ? 'No recent data' : 'No data',
          color: 'text-gray-400',
          icon: '\u26AA'
        }

  const lastUpdated = current && currentTime !== null
    ? (stale ? formatDateTime : formatTime)(currentTime)
    : ''

  return (

    <div className="min-h-screen bg-[#0f0f0f] text-white p-8">

      <p className="text-xs tracking-widest text-white uppercase mb-1">
        Real-time System Monitor
      </p>

      {hostsError && (
        <div className="mb-4">
          <LoadError message={hostsError} onRetry={() => refetchHosts()} />
        </div>
      )}

      {hostsLoading === false && !hostsError && hosts.length === 0 && <GettingStarted />}

      {/* HEADER */}

      <div className="flex flex-wrap items-center justify-between gap-3">

        <h1
          className="
            text-4xl
            font-bold
            mb-2
            cursor-pointer
            hover:text-emerald-400
            transition-colors
            inline-flex
            items-center
            gap-2
          "
          onClick={() => navigate('/')}
        >
          PulseIQ
        </h1>

        <div className="flex flex-wrap items-center gap-3 w-full sm:w-auto">

        {/* HOST SELECTOR */}

          <HostSelector
            hosts={hosts}
            selectedHostId={selectedHostId}
            onChange={setSelectedHostId}
          />

          {/* LIVE STATUS */}

          <div
            className={`
              px-3 py-1 rounded-full
              text-xs font-bold
              ${connected
                ? 'text-white'
                : 'bg-red-900 text-red-400'
              }
            `}
          >
            {connected
              ? 'LIVE'
              : 'DISCONNECTED'}
          </div>

          {/* HEALTH STATUS */}

          <div
            className={`
              px-4 py-2
              rounded-full
              text-sm
              font-bold
              bg-[#1a1a1a]
              border border-[#2a2a2a]
              ${health.color}
            `}
          >
            {health.icon} {health.label}
          </div>

        </div>

      </div>

      <p className="text-sm text-white mt-2 mb-4">
        Last Updated: {lastUpdated || '--'}
      </p>

      {/* ALERTS */}

      {/* RECENT ALERTS */}

{alerts.length > 0 && (

  <div className="mb-8">

    <div className="flex items-center justify-between mb-4">

      <h2 className="
        text-2xl
        font-bold
        text-emerald-400
      ">
        Recent Alerts
      </h2>

    </div>

    <div className="
      bg-[#1a1a1a]
      border border-[#2a2a2a]
      rounded-xl
      overflow-hidden
    ">

      {alerts.slice(0, 5).map((alert, index) => {

        const severity = {
  label: alert.severity,
  color:
    alert.severity === "Critical"
      ? "text-red-400"
      : alert.severity === "Warning"
      ? "text-yellow-400"
      : alert.severity === "Normal"
      ? "text-emerald-400"
      : "text-gray-400"
}

        return (

          <div
            key={alert.id}
            className={`
              flex items-center
              justify-between
              px-5 py-4
              ${
                index !== 4
                  ? 'border-b border-[#2a2a2a]'
                  : ''
              }
            `}
          >

            <div className="flex items-center gap-3">

              <span className={severity.color}>
                {'\u25CF'}
              </span>

              <div>

                <p className="text-white text-sm">

                  {(alert.metric_name ?? 'Unknown Metric').replace(/_/g, ' ')}

                  {' '}exceeded threshold

                </p>

                <p className="
                  text-xs
                  text-gray-500
                  mt-1
                ">

                  Current:{' '}
{parseFloat(
  alert.current_value
).toFixed(2)}
                  {' '}|

                  Threshold:
{' '}
{parseFloat(
  alert.threshold_value
).toFixed(2)}

                </p>

              </div>

            </div>

            <span className={`
              text-xs
              font-semibold
              uppercase
              ${severity.color}
            `}>
              {severity.label}
            </span>

          </div>

        )

      })}

    </div>

  </div>

)}

      {/* METRIC CARDS */}

      <div className="
        grid
        grid-cols-2
        md:grid-cols-4
        gap-4
        mb-8
      ">

        {[
          {
            label: 'CPU Usage',
            key: 'cpu_usage',
            threshold: 80,
            unit: '%',
            color: 'text-emerald-400'
          },
          {
            label: 'Memory Usage',
            key: 'memory_usage',
            threshold: 85,
            unit: '%',
            color: 'text-emerald-400'
          },
          {
            label: 'Disk Usage',
            key: 'disk_usage',
            threshold: 90,
            unit: '%',
            color: 'text-emerald-400'
          },
          {
            label: 'Network In',
            key: 'network_in',
            threshold: 1000,
            unit: ' KB/s',
            color: 'text-emerald-400'
          },
        ].map(({
          label,
          key,
          unit,
          color
        }) => (

          <div
            key={key}
            className="
              bg-[#1a1a1a]
              border border-[#2a2a2a]
              rounded-xl
              p-5
            "
          >

            <p className="
              text-xs
              text-gray-500
              uppercase
              tracking-widest
              mb-2
            ">
              {label}
            </p>

            <p className={`text-4xl font-bold ${color}`}>

              {current
                ? parseFloat(
                    current[key]
                  ).toFixed(1)
                : '--'}

              <span className="
                text-lg
                font-normal
                text-gray-500
              ">
                {unit}
              </span>

            </p>

          </div>

        ))}

      </div>


      {/* SYSTEM INFO */}

      {systemInfo && (systemInfo.hostname || systemInfo.os) && (
        <div className="bg-[#1a1a1a] border border-[#2a2a2a] rounded-xl p-5 mb-8">

          <h2 className="text-lg font-semibold mb-4 text-white">
            System Information
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
            {[
              ['Hostname', systemInfo.hostname],
              ['OS', systemInfo.os],
              ['CPU', systemInfo.cpu_model],
              ['RAM', formatMemory(systemInfo.total_memory_mb)],
              ['Uptime', formatUptime(systemInfo.boot_time)],
            ].map(([label, value]) => (
              <div key={label}>
                <span className="text-gray-500">{label}:</span>
                <span className="ml-2 text-white">{value || '\u2014'}</span>
              </div>
            ))}
          </div>

        </div>
      )}

      {/* TIME RANGE */}

      <div className="flex justify-end mb-4">

        <select
          aria-label="Time range"

          value={timeRange}

          onChange={(e) =>
            setTimeRange(
              e.target.value
            )
          }

          className="
            bg-[#1a1a1a]
            border border-[#2a2a2a]
            text-white
            px-4 py-2
            rounded-lg
            outline-none
          "
        >

          <option value="1m">Last 1 Min</option>
          <option value="5m">Last 5 Min</option>
          <option value="15m">Last 15 Min</option>
          <option value="1h">Last 1 Hour</option>

        </select>

      </div>

      {/* CHARTS */}

      <div className="
        grid
        grid-cols-1
        md:grid-cols-2
        gap-4
      ">

        {[
          {
            label: 'CPU Usage %',
            key: 'cpu_usage',
            color: '#10b981'
          },
          {
            label: 'Memory Usage %',
            key: 'memory_usage',
            color: '#10b981'
          },
          {
            label: 'Disk Usage %',
            key: 'disk_usage',
            color: '#10b981'
          },
          {
            label: 'Network In (KB/s)',
            key: 'network_in',
            color: '#10b981'
          },
        ].map(({
          label,
          key,
          color
        }) => (

          <div
            key={key}
            className="
              bg-[#1a1a1a]
              border border-[#2a2a2a]
              rounded-xl
              p-5
            "
          >

            <h3 className="
              text-sm
              text-gray-400
              mb-4
            ">
              {label}
            </h3>

            <Line
              aria-label={`${label} over time`}
              data={chartData(key, color)}
              options={chartOptions}
            />

          </div>

        ))}

      </div>

    </div>

  )

}
