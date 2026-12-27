import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { API_BASE_URL } from '../config/api';
import IncidentCard from '../components/PublicIncidentCard';
import PageBrand from '../components/PageBrand';
import { accentColours } from '../utils/accent';
import { formatDate } from '../utils/dateTime';

const buttonClass =
  'rounded-lg border border-[#383838] px-4 py-2 text-sm text-white hover:bg-[#202020] disabled:opacity-40';

// Resolved incidents under the date they were resolved, newest first.
function groupByDate(incidents) {
  const days = new Map();
  incidents.forEach((incident) => {
    const day = formatDate(incident.resolved_at, undefined, { dateStyle: 'long' });
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(incident);
  });
  return [...days];
}

export default function StatusPageHistory() {
  const { slug } = useParams();
  const [search, setSearch] = useSearchParams();
  const page = Math.max(1, Number.parseInt(search.get('page'), 10) || 1);
  const key = `${slug}:${page}`;
  const [result, setResult] = useState({ key: null, data: null, error: '' });

  useEffect(() => {
    const controller = new AbortController();

    const load = async () => {
      try {
        const response = await fetch(
          `${API_BASE_URL}/api/public/status/${encodeURIComponent(slug)}/history?page=${page}`,
          { signal: controller.signal }
        );
        const body = await response.json().catch(() => null);
        if (!response.ok || !body) {
          throw new Error(body?.message || 'Unable to load incident history.');
        }
        setResult({ key, data: body, error: '' });
      } catch (err) {
        if (err.name === 'AbortError') return;
        setResult({
          key,
          data: null,
          error: err instanceof TypeError ? 'Unable to load incident history.' : err.message,
        });
      }
    };

    void load();
    return () => controller.abort();
  }, [slug, page, key]);

  const { data, error } = result.key === key ? result : { data: null, error: '' };

  return (
    <div className="min-h-screen bg-[#0b0b0b] px-4 py-12 text-white sm:px-8">
      <main className="mx-auto max-w-3xl space-y-8">
        <PageBrand page={data} />
        <header>
          <Link to={`/status/${encodeURIComponent(slug)}`} className="text-sm underline"
            style={{ color: accentColours(data?.accent_color).link }}>
            Back to current status
          </Link>
          <h1 className="mt-3 text-2xl font-semibold">
            {data?.title ? `${data.title}: incident history` : 'Incident history'}
          </h1>
        </header>

        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        {!data && !error && <p className="text-sm text-gray-400">Loading history...</p>}

        {data && (
          <>
            {data.incidents.length === 0 && (
              <p className="text-sm text-gray-400">No resolved incidents on this page of history.</p>
            )}
            {groupByDate(data.incidents).map(([day, incidents]) => (
              <section key={day} className="space-y-3">
                <h2 className="text-lg font-semibold">{day}</h2>
                {incidents.map((incident) => (
                  <IncidentCard key={incident.id} incident={incident} />
                ))}
              </section>
            ))}
            <nav aria-label="History pages" className="flex items-center justify-between">
              <button type="button" className={buttonClass} disabled={page <= 1}
                onClick={() => setSearch({ page: String(page - 1) })}>
                Newer
              </button>
              <span className="text-xs text-gray-400">Page {data.page} of {data.total_pages}</span>
              <button type="button" className={buttonClass} disabled={page >= data.total_pages}
                onClick={() => setSearch({ page: String(page + 1) })}>
                Older
              </button>
            </nav>
          </>
        )}
      </main>
    </div>
  );
}
