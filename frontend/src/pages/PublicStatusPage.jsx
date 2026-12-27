import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { API_BASE_URL } from '../config/api';

function formatDate(value) {
  if (!value) return 'No check recorded yet';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unknown' : date.toLocaleString();
}

function statusStyle(status) {
  switch (String(status || '').toUpperCase()) {
    case 'UP':
    case 'OPERATIONAL':
      return 'border-emerald-900 bg-emerald-950/30 text-emerald-300';
    case 'DOWN':
    case 'ERROR':
    case 'FAILED':
    case 'MAJOR_OUTAGE':
      return 'border-red-900 bg-red-950/30 text-red-300';
    case 'PARTIAL_OUTAGE':
      return 'border-orange-900 bg-orange-950/30 text-orange-300';
    case 'DEGRADED':
      return 'border-yellow-900 bg-yellow-950/30 text-yellow-300';
    case 'MAINTENANCE':
      return 'border-sky-900 bg-sky-950/30 text-sky-300';
    default:
      return 'border-amber-900 bg-amber-950/30 text-amber-300';
  }
}

function statusLabel(status) {
  switch (String(status || '').toUpperCase()) {
    case 'UP':
    case 'OPERATIONAL':
      return 'Operational';
    case 'DOWN':
    case 'ERROR':
    case 'FAILED':
      return 'Down';
    case 'MAINTENANCE':
      return 'Under maintenance';
    default:
      return 'Unknown';
  }
}

const HEADLINES = {
  OPERATIONAL: 'All selected systems are operational',
  DEGRADED: 'Some systems are experiencing issues',
  PARTIAL_OUTAGE: 'Partial outage',
  MAJOR_OUTAGE: 'Major outage',
  MAINTENANCE: 'Some systems are under maintenance',
  UNKNOWN: 'Some system statuses are unknown',
};

const REFRESH_MS = 30000;
const TIMEOUT_MS = 15000;

const EMPTY = {
  slug: null,
  data: null,
  incidents: null,
  historyDays: null,
  updatedAt: null,
  stale: false,
  error: '',
};

function IncidentCard({ incident }) {
  return (
    <article className="space-y-4 rounded-xl border border-[#292929] bg-[#141414] p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold text-white">{incident.title}</h3>
          <p className="mt-1 text-xs capitalize text-gray-400">{incident.impact} impact</p>
        </div>
        <span className={`rounded-full border px-3 py-1 text-xs capitalize ${
          incident.status === 'resolved'
            ? 'border-emerald-900 bg-emerald-950/30 text-emerald-300'
            : 'border-amber-900 bg-amber-950/30 text-amber-300'
        }`}>
          {incident.status}
        </span>
      </div>

      {incident.affected_monitors?.length > 0 && (
        <p className="text-xs text-gray-400">
          Affected services: {incident.affected_monitors.map((monitor) => monitor.name).join(', ')}
        </p>
      )}

      <div className="space-y-4 border-l border-[#383838] pl-4">
        {(incident.updates || []).map((update) => (
          <div key={update.id}>
            <p className="text-xs font-medium capitalize text-emerald-400">{update.status}</p>
            <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-gray-300">{update.message}</p>
            <p className="mt-1 text-xs text-gray-500">{formatDate(update.created_at)}</p>
          </div>
        ))}
      </div>
    </article>
  );
}

export default function PublicStatusPage() {
  const { slug } = useParams();
  const [state, setState] = useState(EMPTY);

  useEffect(() => {
    let active = true;
    let timer;
    let controller;
    const base = `${API_BASE_URL}/api/public/status/${encodeURIComponent(slug)}`;

    // Applies a change on top of what is already shown for this address.
    const apply = (change) => {
      if (!active) return;
      setState((current) => ({
        ...(current.slug === slug ? current : EMPTY),
        slug,
        ...change,
      }));
    };

    const getJson = async (url) => {
      const response = await fetch(url, { signal: controller.signal });
      const body = await response.json().catch(() => null);
      return { response, body };
    };

    const refresh = async () => {
      controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);

      try {
        const page = await getJson(base);

        // Gone or unpublished: stop showing the old copy.
        if (page.response.status === 404) {
          apply({ ...EMPTY, slug, error: page.body?.message || 'This status page could not be found.' });
          return;
        }
        if (!page.response.ok || !page.body) {
          throw new Error(page.body?.message || page.body?.error || 'Unable to load status.');
        }

        apply({ data: page.body, error: '' });

        const history = await getJson(`${base}/incidents`);
        if (!history.response.ok || !Array.isArray(history.body?.incidents)) {
          throw new Error('Unable to load incidents.');
        }

        apply({
          incidents: history.body.incidents,
          historyDays: history.body.history_days ?? null,
          updatedAt: new Date().toISOString(),
          stale: false,
        });
      } catch (err) {
        const message = err.name === 'AbortError' || err instanceof TypeError
          ? 'Unable to load status.'
          : err.message;
        apply({ stale: true, error: message });
      } finally {
        clearTimeout(timeout);
        // The next refresh is scheduled only after this one has finished.
        if (active) timer = setTimeout(refresh, REFRESH_MS);
      }
    };

    void refresh();

    return () => {
      active = false;
      clearTimeout(timer);
      controller?.abort();
    };
  }, [slug]);

  const { data, incidents, historyDays, updatedAt, stale, error } =
    state.slug === slug ? state : EMPTY;
  const loading = !data && !error;
  const overall = data?.overall_status || 'UNKNOWN';
  const openIncidents = (incidents || []).filter((incident) => incident.status !== 'resolved');
  const pastIncidents = (incidents || []).filter((incident) => incident.status === 'resolved');
  const maintenance = [
    ...(data?.maintenance?.active || []).map((item) => ({ ...item, active: true })),
    ...(data?.maintenance?.upcoming || []),
  ];

  return (
    <div className="min-h-screen bg-[#0b0b0b] px-4 py-12 text-white sm:px-8">
      <main className="mx-auto max-w-3xl">
        <div className="mb-10 flex items-center justify-between gap-4">
          <Link to="/" className="text-xl font-bold tracking-tight text-emerald-400">
            PulseIQ
          </Link>
          <span className="text-xs uppercase tracking-widest text-gray-500">System status</span>
        </div>

        {loading ? (
          <div className="rounded-xl border border-[#292929] bg-[#141414] p-8 text-sm text-gray-400">
            Loading current status...
          </div>
        ) : !data ? (
          <div role="alert" className="rounded-xl border border-red-900 bg-[#141414] p-8">
            <h1 className="text-xl font-semibold">Status page unavailable</h1>
            <p className="mt-3 text-sm text-gray-400">{error}</p>
          </div>
        ) : (
          <>
            {stale && (
              <p role="status" className="mb-4 rounded-lg border border-amber-900 bg-amber-950/30 p-4 text-sm text-amber-300">
                Couldn&apos;t update. {updatedAt
                  ? `Last full update: ${formatDate(updatedAt)}.`
                  : 'Some information is missing.'}{' '}
                Retrying automatically.
              </p>
            )}

            <header className={`rounded-xl border p-6 sm:p-8 ${statusStyle(overall)}`}>
              <p className="text-xs font-semibold uppercase tracking-widest opacity-80">Current status</p>
              <h1 className="mt-3 text-3xl font-semibold">{data.title}</h1>
              {data.description && (
                <p className="mt-3 max-w-2xl text-sm leading-6 opacity-80">{data.description}</p>
              )}
              <p className="mt-6 text-lg font-medium">
                {HEADLINES[overall] || HEADLINES.UNKNOWN}
              </p>
            </header>

            {openIncidents.length > 0 && (
              <section className="mt-8 space-y-4">
                <h2 className="text-lg font-semibold">Active incidents</h2>
                {openIncidents.map((incident) => (
                  <IncidentCard key={incident.id} incident={incident} />
                ))}
              </section>
            )}

            {maintenance.length > 0 && (
              <section className="mt-8 space-y-4">
                <h2 className="text-lg font-semibold">Scheduled maintenance</h2>
                <ul className="divide-y divide-[#292929] rounded-xl border border-[#292929] bg-[#141414]">
                  {maintenance.map((item, index) => (
                    <li key={`${item.starts_at}-${index}`} className="p-5">
                      <p className={`text-xs font-semibold uppercase tracking-wide ${item.active ? 'text-sky-300' : 'text-gray-400'}`}>
                        {item.active ? 'In progress' : 'Upcoming'}
                      </p>
                      <p className="mt-1 text-sm text-white">
                        {formatDate(item.starts_at)} to {formatDate(item.ends_at)}
                      </p>
                      <p className="mt-1 text-xs text-gray-500">
                        Affected services: {item.monitors.join(', ')}
                      </p>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section className="mt-8">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-lg font-semibold">Monitored services</h2>
                <span className="text-xs text-gray-500">Refreshes every 30 seconds</span>
              </div>

              {data.monitors?.length ? (
                <div className="overflow-hidden rounded-xl border border-[#292929] bg-[#141414]">
                  {data.monitors.map((monitor) => (
                    <article
                      key={monitor.id}
                      className="flex flex-col gap-3 border-b border-[#292929] p-5 last:border-b-0 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0">
                        <h3 className="truncate font-medium text-white">{monitor.name}</h3>
                        <p className="mt-1 text-xs text-gray-500">
                          Last checked: {formatDate(monitor.checked_at)}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-4">
                        {monitor.response_time_ms != null && (
                          <span className="text-sm text-gray-400">
                            {monitor.response_time_ms} ms
                          </span>
                        )}
                        <span className={`rounded-full border px-3 py-1 text-xs font-medium ${statusStyle(monitor.status)}`}>
                          {statusLabel(monitor.status)}
                        </span>
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <p className="rounded-xl border border-[#292929] bg-[#141414] p-6 text-sm text-gray-400">
                  No active monitors are currently displayed on this page.
                </p>
              )}
            </section>

            <section className="mt-8 space-y-4">
              <h2 className="text-lg font-semibold">Past incidents</h2>
              {pastIncidents.length > 0 ? (
                pastIncidents.map((incident) => (
                  <IncidentCard key={incident.id} incident={incident} />
                ))
              ) : (
                <p className="rounded-xl border border-[#292929] bg-[#141414] p-5 text-sm text-gray-400">
                  {incidents === null
                    ? 'Incidents could not be loaded.'
                    : `No resolved incidents${historyDays ? ` in the past ${historyDays} days` : ''}.`}
                </p>
              )}
            </section>
          </>
        )}

        <footer className="mt-12 border-t border-[#242424] pt-5 text-xs text-gray-600">
          Status updates powered by PulseIQ
        </footer>
      </main>
    </div>
  );
}



