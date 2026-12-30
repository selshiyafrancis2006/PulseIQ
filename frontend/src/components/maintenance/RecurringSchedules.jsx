import { useEffect, useState } from 'react';
import { apiFetch } from '../../utils/apiFetch';
import { WEEKDAYS, formatWindowDate, scopeName } from '../../utils/maintenance';
import WriteOnly from '../WriteOnly'

export default function RecurringSchedules({ url, version, onChanged }) {
  const [schedules, setSchedules] = useState([]);
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;

    (async () => {
      try {
        const response = await apiFetch(url);
        if (!response.ok) throw new Error();
        const data = await response.json();

        if (active) {
          setSchedules(Array.isArray(data) ? data : []);
          setError('');
        }
      } catch {
        if (active) setError('Could not load recurring windows.');
      }
    })();

    return () => {
      active = false;
    };
  }, [url, version]);

  async function stop(id) {
    const question =
      'Stop repeating? Upcoming occurrences are removed. One already running continues until you end it.';
    if (!window.confirm(question)) return;

    setBusyId(id);
    setError('');

    try {
      const response = await apiFetch(`${url}/${id}`, { method: 'DELETE' });
      if (!response.ok) throw new Error();
      onChanged();
    } catch {
      setError('Could not stop the recurring window.');
    } finally {
      setBusyId(null);
    }
  }

  if (!error && schedules.length === 0) return null;

  return (
    <section className="rounded-xl border border-[#292929] bg-[#141414] p-6">
      <h2 className="text-lg font-medium text-white">Recurring windows</h2>
      {error && (
        <p role="alert" className="mt-2 text-sm text-red-300">
          {error}
        </p>
      )}
      <ul className="divide-y divide-[#292929]">
        {schedules.map((item) => (
          <li
            key={item.id}
            className="flex flex-wrap items-center justify-between gap-3 py-4"
          >
            <div className="min-w-0">
              <p className="text-sm font-medium text-white">{scopeName(item)}</p>
              {item.reason && (
                <p className="mt-1 text-sm text-gray-300">{item.reason}</p>
              )}
              <p className="mt-1 text-xs text-gray-500">
                {item.weekdays.map((day) => WEEKDAYS[day]).join(', ')} at{' '}
                {item.start_time} ({item.timezone}) for {item.duration_minutes}{' '}
                min
                {item.next_starts_at &&
                  `; next: ${formatWindowDate(item.next_starts_at)}`}
              </p>
            </div>
            <WriteOnly>
              <button
                type="button"
                disabled={busyId === item.id}
                onClick={() => stop(item.id)}
                className="rounded-lg border border-red-900 px-4 py-2 text-sm text-red-300 hover:bg-red-950/40 disabled:opacity-50"
              >
                Stop repeating
              </button>
            </WriteOnly>
          </li>
        ))}
      </ul>
    </section>
  );
}
