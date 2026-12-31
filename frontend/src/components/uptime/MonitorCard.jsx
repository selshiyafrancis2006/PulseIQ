import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../../utils/apiFetch';
import { API_BASE_URL } from '../../config/api';
import ResponseTimeChart from './ResponseTimeChart';
import MonitorStatusBadge from './MonitorStatusBadge';
import MaintenanceBadge from './MaintenanceBadge';
import { Link } from 'react-router-dom';
import WriteOnly from '../WriteOnly'
function MonitorCard({

  monitor,
  timeRange,
  onEdit,
  onTogglePause,
  onRotateHeartbeatToken,
  heartbeatRotationPopup,
  onDismissHeartbeatRotationPopup,
  onDelete,
  busy,
}) {


  const cardRef = useRef(null);
  const [history, setHistory] = useState([]);
  const [uptime, setUptime] = useState(null);
  const [events, setEvents] = useState([]);
  const [now, setNow] = useState(() => Date.now());
  const [copiedToken, setCopiedToken] = useState(null);

  useEffect(() => {
    const fetchData = async () => {
      try {
        const [h, u, e] = await Promise.all([
          apiFetch(`${API_BASE_URL}/api/monitors/${monitor.id}/history?range=${timeRange}`).then(r => { if (!r.ok) throw new Error("Failed to fetch monitor history"); return r.json(); }),
          apiFetch(
            `${API_BASE_URL}/api/monitors/${monitor.id}/uptime?range=${timeRange}`
          ).then((r) => {
            if (!r.ok) throw new Error('Failed to fetch monitor uptime');
            return r.json();
          }),
          apiFetch(`${API_BASE_URL}/api/monitors/${monitor.id}/events`).then(r => r.json()),
        ]);

        setHistory(h.reverse());
        setUptime(u.uptime);
        setEvents(e);
      } catch (err) {
        console.error(err);
      }
    };

    fetchData();
  }, [monitor.id, timeRange]);

  const getTrend = () => {
    const validMeasurements = history
      .filter((item) => item.response_time_ms != null)
      .map((item) => Number(item.response_time_ms))
      .filter((value) => Number.isFinite(value));

    if (validMeasurements.length < 2) {
      return { icon: '-', color: 'text-gray-500' };
    }

    const latest = validMeasurements[validMeasurements.length - 1];
    const previous = validMeasurements[validMeasurements.length - 2];

    if (latest > previous) {
      return { icon: '\u2191', color: 'text-gray-400' };
    }

    if (latest < previous) {
      return { icon: '\u2193', color: 'text-emerald-400' };
    }

    return { icon: '\u2192', color: 'text-gray-500' };
  };

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  const getLiveStatus = () => {
    if (monitor.is_active === false) return 'PAUSED';
    if (!monitor.checked_at) return 'STALE';

    const checkedAt = new Date(monitor.checked_at).getTime();
    if (!Number.isFinite(checkedAt)) return 'STALE';

    return now - checkedAt < 120000 ? 'LIVE' : 'STALE';
  };

  const getEventColor = (type) => {
    switch (type) {
      case 'DOWN':
        return 'text-gray-400';
      case 'UP':
        return 'text-emerald-400';
      case 'SLOW':
        return 'text-gray-400';
      default:
        return 'text-gray-500';
    }
  };

  const trend = getTrend();
  const liveStatus = getLiveStatus();

  return (
    <div
      ref={cardRef}
      data-monitor-id={monitor.id}
      className="border border-[#2a2a2a] rounded-lg bg-[#111] hover:bg-[#151515] transition"
    >

      {/* ================= HEADER ================= */}
      <div className="flex items-center justify-between px-5 py-4 border-b border-[#2a2a2a]">
        
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-3">
            <h3 className="text-white font-semibold text-lg">
              {monitor.name}
            </h3>

            <Link
              to={`/uptime/${monitor.id}`}
              className="text-sm text-emerald-400 hover:text-emerald-300"
            >
    View details {'\u2192'}
            </Link>
          </div>
          <p className="text-gray-500 text-sm">
            {monitor.monitor_type === 'DNS'
              ? `DNS - ${monitor.dns_hostname} - ${monitor.dns_record_type}`
              : monitor.monitor_type === 'TCP'
                ? `TCP - ${monitor.tcp_host?.includes(':') && !monitor.tcp_host.startsWith('[') ? `[${monitor.tcp_host}]` : monitor.tcp_host}:${monitor.tcp_port}`
                : monitor.url}
          </p>
          {monitor.tags && monitor.tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mt-0.5">
              {monitor.tags.map((tag) => (
                <span
                  key={tag}
                  className="
                    px-2 py-0.5
                    rounded-full
                    bg-[#0f0f0f]
                    border border-[#2a2a2a]
                    text-xs
                    text-gray-400
                  "
                >
                  {tag}
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="relative flex flex-wrap items-center gap-2">
          <MaintenanceBadge monitor={monitor} />
          <MonitorStatusBadge
            status={monitor.status}
            responseTime={monitor.response_time_ms}
          />

          {monitor.monitor_type === 'HEARTBEAT' && (
            <WriteOnly>
              <button
                type="button"
                onClick={() => onRotateHeartbeatToken(monitor)}
                disabled={busy}
                className="rounded-md border border-amber-800 px-3 py-1.5 text-sm text-amber-300 hover:bg-[#252525] disabled:opacity-50"
              >
                Rotate token
              </button>
            </WriteOnly>
          )}

          
          {heartbeatRotationPopup?.id === monitor.id && (
            <div
              role="dialog"
              aria-label="Heartbeat token rotated"
              className="absolute right-0 top-full z-50 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-lg border border-emerald-800 bg-[#101510] p-3 shadow-xl"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-sm font-medium text-emerald-300">
          Heartbeat token rotated successfully
                  </p>
                  <p className="mt-1 text-xs text-gray-400">
          Update your heartbeat service with this new token.
          Save it now; it cannot be retrieved again.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={onDismissHeartbeatRotationPopup}
                  aria-label="Dismiss token popup"
                  className="rounded px-2 text-lg text-gray-400 hover:bg-white/10 hover:text-white"
                >
        x
                </button>
              </div>

              <div className="mt-3 flex gap-2">
                <input
                  readOnly
                  value={heartbeatRotationPopup.token}
                  aria-label="New heartbeat token"
                  className="min-w-0 flex-1 rounded-md border border-gray-700 bg-black/40 px-2 py-2 text-xs text-gray-200"
                />

                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const tokenToCopy = heartbeatRotationPopup.token;
                      await navigator.clipboard.writeText(tokenToCopy);
                      setCopiedToken(tokenToCopy);
                      setTimeout(() => {
                        setCopiedToken((current) =>
                          current === tokenToCopy ? null : current
                        );
                      }, 3000);
                    } catch {
                      setCopiedToken(null);
                    }
                  }}
                  className="rounded-md bg-emerald-700 px-3 py-2 text-xs font-medium text-white hover:bg-emerald-600"
                >
        Copy token
                </button>
              </div>

              {copiedToken === heartbeatRotationPopup.token && (
                <p className="mt-2 text-xs text-emerald-300" role="status">
        Token copied to clipboard.
                </p>
              )}
            </div>
          )}


          <WriteOnly>
            <button
              type="button"
              onClick={() => onEdit(monitor)}
              disabled={busy}
              className="rounded-md border border-[#3a3a3a] px-3 py-1.5 text-sm text-gray-200 hover:bg-[#252525] disabled:opacity-50"
            >
              Edit
            </button>
          </WriteOnly>

          <WriteOnly>
            <button
              type="button"
              onClick={() => onTogglePause(monitor)}
              disabled={busy}
              className="rounded-md border border-[#3a3a3a] px-3 py-1.5 text-sm text-gray-200 hover:bg-[#252525] disabled:opacity-50"
            >
              {monitor.is_active === false ? 'Resume' : 'Pause'}
            </button>
          </WriteOnly>

          <WriteOnly>
            <button
              type="button"
              onClick={() => onDelete(monitor)}
              disabled={busy}
              className="rounded-md border border-[#3a3a3a] px-3 py-1.5 text-sm text-gray-200 hover:bg-[#1b1b1b] disabled:opacity-50"
            >
              Delete
            </button>
          </WriteOnly>
        </div>
      </div>

      {/* ================= METRICS ================= */}
      <div className="grid grid-cols-4 gap-4 px-5 py-4 items-center">

        {/* Chart */}
        <div className="col-span-1">
          <ResponseTimeChart
            data={history}
            status={monitor.status}
            responseTime={monitor.response_time_ms}
          />
        </div>

        {/* Response Time */}
        <div className="text-right">
          <p className="text-xs text-gray-500 uppercase">Response</p>
          <div className="flex justify-end items-center gap-2">
            <span className={`text-sm ${trend.color}`}>
              {trend.icon}
            </span>
            <span className="text-white font-semibold">
              {monitor.response_time_ms ?? '--'} ms
            </span>
          </div>
        </div>

        {/* Uptime */}
        <div className="text-right">
          <p className="text-xs text-gray-500 uppercase">Uptime</p>
          <span className="text-white font-semibold">
            {uptime !== null ? `${uptime}%` : '--'}
          </span>
        </div>

        {/* Live Status */}
        <div className="text-right">
          <p className="text-xs text-gray-500 uppercase">Status</p>
          <span
            className={`text-xs font-semibold ${
              liveStatus === 'LIVE' ? 'text-emerald-400' : 'text-gray-500'
            }`}
          >
            {liveStatus === 'LIVE' ? '\u25CF' : liveStatus === 'PAUSED' ? '\u275A\u275A' : '\u25CB'} {liveStatus}
          </span>
        </div>
      </div>

      {/* ================= INCIDENTS ================= */}
      <div className="px-5 pb-4 border-t border-[#2a2a2a] pt-3">
        <p className="text-xs text-gray-500 mb-2 uppercase tracking-wide">
          Recent Incidents
        </p>

        {events.length === 0 ? (
          <p className="text-xs text-gray-600">No incidents</p>
        ) : (
          <div className="space-y-1">
            {events.slice(0, 3).map((event) => (
              <div
                key={event.id}
                className="flex justify-between text-xs"
              >
                <span className={getEventColor(event.type)}>
                  {event.type === 'DOWN' ? '\u25BC' : event.type === 'UP' ? '\u25B2' : '\u25CF'} {event.type}
                </span>
                <span className="text-gray-500">
                  {event.message}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default MonitorCard;
