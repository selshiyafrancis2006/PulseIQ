import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { API_BASE_URL } from '../config/api';
import { apiFetch } from '../utils/apiFetch';
import {
  DURATION_PRESETS,
  EVERYTHING_MUTES,
  MAX_DURATION_MINUTES,
  MAX_REASON_LENGTH,
  ONE_HOST_MUTES,
  ONE_MONITOR_MUTES,
  WEEKDAYS,
  buildEditForm,
  buildSchedulePayload,
  buildUpdatePayload,
  buildWindowPayload,
  formatWindowDate,
  localTimeZone,
  scopeName,
  timeZoneOptions,
} from '../utils/maintenance';
import RecurringSchedules from '../components/maintenance/RecurringSchedules';
import ScopeOptions from '../components/maintenance/ScopeOptions';
import WriteOnly from '../components/WriteOnly'

const WINDOWS_URL = `${API_BASE_URL}/api/maintenance-windows`;
const REFRESH_MS = 30000;
const PAGE_SIZE = 20;
const EXTEND_MINUTES = 30;
const EMPTY_LIST = {
  key: '',
  items: [],
  total: 0,
  counts: { active: 0, upcoming: 0, ended: 0 },
};

const TABS = [
  { key: 'active', label: 'Active' },
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'ended', label: 'Ended' },
];

const STATE_STYLES = {
  active: 'border-amber-800 bg-amber-950/40 text-amber-300',
  upcoming: 'border-sky-800 bg-sky-950/40 text-sky-300',
  ended: 'border-[#383838] bg-[#1c1c1c] text-gray-400',
};

const inputClass =
  'mt-2 w-full rounded-lg border border-[#303030] bg-[#111] px-4 py-3 text-sm text-white outline-none focus:border-emerald-500';

const EMPTY_FORM = {
  monitorId: '',
  reason: '',
  startMode: 'now',
  startsAt: '',
  durationChoice: '60',
  customMinutes: '',
  weekdays: [0],
  startTime: '02:00',
  timezone: localTimeZone(),
};

const TIME_ZONES = timeZoneOptions();

async function readJson(response) {
  return response.json().catch(() => ({}));
}

export default function MaintenanceWindows() {
  const [list, setList] = useState(EMPTY_LIST);
  const [page, setPage] = useState(1);
  const [version, setVersion] = useState(0);
  const [editing, setEditing] = useState(null);
  const [monitors, setMonitors] = useState([]);
  const [hosts, setHosts] = useState([]);
  const [tab, setTab] = useState('active');
  const [form, setForm] = useState(EMPTY_FORM);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Ignores responses that arrive after a newer request was started.
  const requestRef = useRef(0);
  const listKey = `${tab}:${page}`;
  const reload = () => setVersion((current) => current + 1);

  const loadData = useCallback(async () => {
    const requestId = ++requestRef.current;

    try {
      const [windowsResponse, monitorsResponse, hostsData] = await Promise.all([
        apiFetch(
          `${WINDOWS_URL}?state=${tab}&page=${page}&limit=${PAGE_SIZE}`
        ),
        apiFetch(`${API_BASE_URL}/api/monitors`),
        // Hosts only add choices, so a failure must not break the page.
        apiFetch(`${API_BASE_URL}/api/hosts`)
          .then((response) => (response.ok ? response.json() : []))
          .catch(() => []),
      ]);

      const windowsData = await readJson(windowsResponse);
      const monitorsData = await readJson(monitorsResponse);

      if (!windowsResponse.ok) {
        throw new Error(
          windowsData.message || 'Could not load maintenance windows.'
        );
      }

      if (!monitorsResponse.ok) {
        throw new Error(monitorsData.message || 'Could not load monitors.');
      }

      if (requestId !== requestRef.current) return;

      const total = windowsData.total || 0;
      const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));

      // The last item on this page may have moved to another tab.
      if (page > lastPage) {
        setPage(lastPage);
        return;
      }

      setList({
        key: `${tab}:${page}`,
        items: windowsData.items || [],
        total,
        counts: windowsData.counts || EMPTY_LIST.counts,
      });
      setMonitors(Array.isArray(monitorsData) ? monitorsData : []);
      setHosts(Array.isArray(hostsData) ? hostsData : []);
      setError('');
    } catch (err) {
      if (requestId !== requestRef.current) return;
      setError(err.message || 'Unable to load maintenance windows.');
    } finally {
      setLoading(false);
    }
  }, [tab, page]);

  useEffect(() => {
    void loadData();

    // Window states change with time, so refresh periodically.
    const timer = setInterval(() => void loadData(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [loadData, version]);

  function showTab(key) {
    setTab(key);
    setPage(1);
    setEditing(null);
  }

  const updateForm = (changes) =>
    setForm((current) => ({ ...current, ...changes }));

  async function handleCreate(event) {
    event.preventDefault();
    setError('');
    setNotice('');

    const recurring = form.startMode === 'weekly';
    const built = recurring
      ? buildSchedulePayload(form)
      : buildWindowPayload(form);

    if (!built.ok) {
      setError(built.error);
      return;
    }

    setSubmitting(true);

    try {
      const url = recurring ? `${WINDOWS_URL}/schedules` : WINDOWS_URL;
      const response = await apiFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(built.payload),
      });
      const data = await readJson(response);

      if (!response.ok) {
        throw new Error(data.message || 'Could not create the window.');
      }

      setNotice(
        recurring ? 'Recurring window created.' : 'Maintenance window created.'
      );
      setForm((current) => ({ ...EMPTY_FORM, monitorId: current.monitorId }));
      showTab(recurring || data.state === 'upcoming' ? 'upcoming' : 'active');
      reload();
    } catch (err) {
      setError(err.message || 'Could not create the window.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleEnd(id) {
    setBusyId(id);
    setError('');
    setNotice('');

    try {
      const response = await apiFetch(`${WINDOWS_URL}/${id}/end`, {
        method: 'POST',
      });
      const data = await readJson(response);

      if (!response.ok) {
        throw new Error(data.message || 'Could not end the window.');
      }

      setNotice('Maintenance window ended. Alerts are active again.');
      reload();
    } catch (err) {
      setError(err.message || 'Could not end the window.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete({ id, schedule_id: scheduleId }) {
    const question = scheduleId
      ? 'Skip this occurrence? The recurring window stays in place.'
      : 'Delete this maintenance window?';
    if (!window.confirm(question)) return;

    setBusyId(id);
    setError('');
    setNotice('');

    try {
      const response = await apiFetch(`${WINDOWS_URL}/${id}`, {
        method: 'DELETE',
      });
      const data = await readJson(response);

      if (!response.ok) {
        throw new Error(data.message || 'Could not delete the window.');
      }

      setNotice('Maintenance window deleted.');
      reload();
    } catch (err) {
      setError(err.message || 'Could not delete the window.');
    } finally {
      setBusyId(null);
    }
  }

  const { counts } = list;
  const loadingList = list.key !== listKey;
  const visible = loadingList ? [] : list.items;
  const pageCount = Math.max(1, Math.ceil(list.total / PAGE_SIZE));

  async function saveChanges(id, payload, message) {
    setBusyId(id);
    setError('');
    setNotice('');

    try {
      const response = await apiFetch(`${WINDOWS_URL}/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await readJson(response);

      if (!response.ok) {
        throw new Error(data.message || 'Could not update the window.');
      }

      setNotice(message);
      setEditing(null);
      reload();
    } catch (err) {
      setError(err.message || 'Could not update the window.');
    } finally {
      setBusyId(null);
    }
  }

  function handleExtend(item) {
    const endsAt = new Date(
      new Date(item.ends_at).getTime() + EXTEND_MINUTES * 60000
    ).toISOString();

    return saveChanges(
      item.id,
      { ends_at: endsAt },
      `Window extended by ${EXTEND_MINUTES} minutes.`
    );
  }

  function handleSave(event) {
    event.preventDefault();
    const built = buildUpdatePayload(editing.form, editing.item);

    if (!built.ok) {
      setError(built.error);
      return;
    }

    void saveChanges(editing.item.id, built.payload, 'Maintenance window updated.');
  }

  const updateEdit = (changes) =>
    setEditing((current) => ({
      ...current,
      form: { ...current.form, ...changes },
    }));

  if (loading) {
    return (
      <div className="text-sm text-gray-400">
        Loading maintenance windows...
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl space-y-7">
      <header>
        <p className="text-sm text-emerald-400">PLANNED DOWNTIME</p>
        <h1 className="mt-2 text-3xl font-semibold text-white">
          Maintenance windows
        </h1>
        <p className="mt-2 text-sm text-gray-400">
          Checks keep running during a window. What they cover sends no alerts,
          and monitor checks do not count against uptime.
        </p>
      </header>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-900 bg-red-950/40 p-4 text-sm text-red-300"
        >
          {error}
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="rounded-lg border border-emerald-900 bg-emerald-950/30 p-4 text-sm text-emerald-300"
        >
          {notice}
        </div>
      )}

      <WriteOnly>
        <form
          onSubmit={handleCreate}
          className="space-y-5 rounded-xl border border-[#292929] bg-[#141414] p-6"
        >
          <h2 className="text-lg font-medium text-white">Schedule a window</h2>
  
          <div>
            <label className="block text-sm text-gray-300">
              Applies to
              <select
                className={inputClass}
                value={form.monitorId}
                aria-describedby="maintenance-scope"
                onChange={(event) => updateForm({ monitorId: event.target.value })}
              >
                <ScopeOptions monitors={monitors} hosts={hosts} />
              </select>
              {monitors.length === 0 && (
                <span className="mt-1 block text-xs text-gray-500">
                  You have no monitors yet. Create one in{' '}
                  <Link to="/uptime" className="text-emerald-400 hover:underline">
                    Uptime Monitoring
                  </Link>
                  .
                </span>
              )}
            </label>
            <p id="maintenance-scope" className="mt-2 text-xs text-gray-400">
              {form.monitorId === ''
                ? EVERYTHING_MUTES
                : form.monitorId.startsWith('host:')
                  ? ONE_HOST_MUTES
                  : ONE_MONITOR_MUTES}
            </p>
          </div>
  
          <label className="block text-sm text-gray-300">
            Reason (optional)
            <input
              className={inputClass}
              value={form.reason}
              maxLength={MAX_REASON_LENGTH}
              placeholder="Database upgrade"
              onChange={(event) => updateForm({ reason: event.target.value })}
            />
          </label>
  
          <fieldset className="space-y-3">
            <legend className="text-sm text-gray-300">Starts</legend>
            <div className="flex flex-wrap gap-5 text-sm text-white">
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="radio"
                  name="startMode"
                  className="accent-emerald-500"
                  checked={form.startMode === 'now'}
                  onChange={() => updateForm({ startMode: 'now' })}
                />
                Right now
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="radio"
                  name="startMode"
                  className="accent-emerald-500"
                  checked={form.startMode === 'later'}
                  onChange={() => updateForm({ startMode: 'later' })}
                />
                Schedule for later
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="radio"
                  name="startMode"
                  className="accent-emerald-500"
                  checked={form.startMode === 'weekly'}
                  onChange={() => updateForm({ startMode: 'weekly' })}
                />
                Repeats weekly
              </label>
            </div>
  
            {form.startMode === 'weekly' && (
              <div className="space-y-3">
                <div
                  role="group"
                  aria-label="Days of the week"
                  className="flex flex-wrap gap-4 text-sm text-white"
                >
                  {WEEKDAYS.map((name, day) => (
                    <label key={name} className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        className="accent-emerald-500"
                        checked={form.weekdays.includes(day)}
                        onChange={(event) =>
                          updateForm({
                            weekdays: event.target.checked
                              ? [...form.weekdays, day]
                              : form.weekdays.filter((value) => value !== day),
                          })
                        }
                      />
                      {name}
                    </label>
                  ))}
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="block text-sm text-gray-300">
                    Start time
                    <input
                      type="time"
                      className={inputClass}
                      value={form.startTime}
                      onChange={(event) =>
                        updateForm({ startTime: event.target.value })
                      }
                    />
                  </label>
                  <label className="block text-sm text-gray-300">
                    Time zone
                    <select
                      className={inputClass}
                      value={form.timezone}
                      onChange={(event) =>
                        updateForm({ timezone: event.target.value })
                      }
                    >
                      {TIME_ZONES.map((zone) => (
                        <option key={zone} value={zone}>
                          {zone}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>
            )}
  
            {form.startMode === 'later' && (
              <label className="block text-sm text-gray-300">
                Start date and time
                <input
                  type="datetime-local"
                  className={inputClass}
                  value={form.startsAt}
                  onChange={(event) => updateForm({ startsAt: event.target.value })}
                />
              </label>
            )}
          </fieldset>
  
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block text-sm text-gray-300">
              Duration
              <select
                className={inputClass}
                value={form.durationChoice}
                onChange={(event) =>
                  updateForm({ durationChoice: event.target.value })
                }
              >
                {DURATION_PRESETS.map((preset) => (
                  <option key={preset.value} value={String(preset.value)}>
                    {preset.label}
                  </option>
                ))}
                <option value="custom">Custom...</option>
              </select>
            </label>
  
            {form.durationChoice === 'custom' && (
              <label className="block text-sm text-gray-300">
                Custom duration (minutes)
                <input
                  type="number"
                  min="1"
                  max={MAX_DURATION_MINUTES}
                  className={inputClass}
                  value={form.customMinutes}
                  onChange={(event) =>
                    updateForm({ customMinutes: event.target.value })
                  }
                />
              </label>
            )}
          </div>
  
          <button
            type="submit"
            disabled={submitting}
            className="rounded-lg bg-emerald-500 px-5 py-3 text-sm font-semibold text-black transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting ? 'Creating...' : 'Create window'}
          </button>
        </form>
      </WriteOnly>

      <RecurringSchedules
        url={`${WINDOWS_URL}/schedules`}
        version={version}
        onChanged={reload}
      />

      <section className="rounded-xl border border-[#292929] bg-[#141414] p-6">
        <div role="tablist" className="mb-4 flex flex-wrap gap-2">
          {TABS.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={tab === item.key}
              onClick={() => showTab(item.key)}
              className={`rounded-lg px-4 py-2 text-sm transition ${
                tab === item.key
                  ? 'bg-emerald-500 font-semibold text-black'
                  : 'border border-[#383838] text-gray-300 hover:bg-[#202020]'
              }`}
            >
              {item.label} ({counts[item.key]})
            </button>
          ))}
        </div>

        {loadingList ? (
          <p className="p-5 text-sm text-gray-400">Loading windows...</p>
        ) : visible.length === 0 ? (
          <p className="rounded-lg border border-dashed border-[#333] p-5 text-sm text-gray-400">
            No {tab} maintenance windows.
          </p>
        ) : (
          <ul className="divide-y divide-[#292929]">
            {visible.map((item) => (
              <li
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-3 py-4"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-white">
                      {scopeName(item)}
                    </span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-xs capitalize ${STATE_STYLES[item.state]}`}
                    >
                      {item.state}
                    </span>
                    {item.schedule_id && (
                      <span className="text-xs text-gray-500">Repeats weekly</span>
                    )}
                  </div>
                  {item.reason && (
                    <p className="mt-1 text-sm text-gray-300">{item.reason}</p>
                  )}
                  <p className="mt-1 text-xs text-gray-500">
                    {formatWindowDate(item.starts_at)} to{' '}
                    {formatWindowDate(item.ends_at)}
                  </p>
                  {item.ended_early_at && (
                    <p className="mt-1 text-xs text-gray-500">
                      Ended early by {item.ended_by_email || 'a deleted user'}
                      {item.scheduled_ends_at &&
                        `; was due to end ${formatWindowDate(item.scheduled_ends_at)}`}
                    </p>
                  )}
                </div>

                <div className="flex gap-2">
                  {item.state === 'active' && (
                    <WriteOnly>
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => handleEnd(item.id)}
                        className="rounded-lg border border-[#383838] px-4 py-2 text-sm text-white hover:bg-[#202020] disabled:opacity-50"
                      >
                        End now
                      </button>
                    </WriteOnly>
                  )}
                  {item.state === 'active' && (
                    <WriteOnly>
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => handleExtend(item)}
                        className="rounded-lg border border-[#383838] px-4 py-2 text-sm text-white hover:bg-[#202020] disabled:opacity-50"
                      >
                        Extend {EXTEND_MINUTES} min
                      </button>
                    </WriteOnly>
                  )}
                  {item.state !== 'ended' && (
                    <WriteOnly>
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() =>
                          setEditing({ item, form: buildEditForm(item) })
                        }
                        className="rounded-lg border border-[#383838] px-4 py-2 text-sm text-white hover:bg-[#202020] disabled:opacity-50"
                      >
                        Edit
                      </button>
                    </WriteOnly>
                  )}
                  {item.state === 'upcoming' && (
                    <WriteOnly>
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => handleDelete(item)}
                        className="rounded-lg border border-red-900 px-4 py-2 text-sm text-red-300 hover:bg-red-950/40 disabled:opacity-50"
                      >
                        Delete
                      </button>
                    </WriteOnly>
                  )}
                </div>

                {editing?.item.id === item.id && item.state !== 'ended' && (
                  <form
                    aria-label="Edit window"
                    onSubmit={handleSave}
                    className="grid w-full gap-4 rounded-lg border border-[#303030] p-4 sm:grid-cols-2"
                  >
                    {item.state === 'upcoming' && (
                      <label className="block text-sm text-gray-300">
                        Applies to
                        <select
                          className={inputClass}
                          value={editing.form.monitorId}
                          onChange={(event) =>
                            updateEdit({ monitorId: event.target.value })
                          }
                        >
                          <ScopeOptions monitors={monitors} hosts={hosts} />
                        </select>
                      </label>
                    )}
                    <label className="block text-sm text-gray-300">
                      New reason
                      <input
                        className={inputClass}
                        value={editing.form.reason}
                        maxLength={MAX_REASON_LENGTH}
                        onChange={(event) =>
                          updateEdit({ reason: event.target.value })
                        }
                      />
                    </label>
                    {item.state === 'upcoming' && (
                      <label className="block text-sm text-gray-300">
                        New start
                        <input
                          type="datetime-local"
                          className={inputClass}
                          value={editing.form.startsAt}
                          onChange={(event) =>
                            updateEdit({ startsAt: event.target.value })
                          }
                        />
                      </label>
                    )}
                    <label className="block text-sm text-gray-300">
                      New end
                      <input
                        type="datetime-local"
                        className={inputClass}
                        value={editing.form.endsAt}
                        onChange={(event) =>
                          updateEdit({ endsAt: event.target.value })
                        }
                      />
                    </label>
                    <div className="flex gap-2 sm:col-span-2">
                      <button
                        type="submit"
                        disabled={busyId === item.id}
                        className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-black disabled:opacity-50"
                      >
                        Save changes
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditing(null)}
                        className="rounded-lg border border-[#383838] px-4 py-2 text-sm text-white hover:bg-[#202020]"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}

        {pageCount > 1 && (
          <nav
            aria-label="Pagination"
            className="mt-4 flex items-center justify-between text-sm text-gray-400"
          >
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage(page - 1)}
              className="rounded-lg border border-[#383838] px-4 py-2 text-white disabled:opacity-40"
            >
              Previous
            </button>
            <span>
              Page {page} of {pageCount}
            </span>
            <button
              type="button"
              disabled={page >= pageCount}
              onClick={() => setPage(page + 1)}
              className="rounded-lg border border-[#383838] px-4 py-2 text-white disabled:opacity-40"
            >
              Next
            </button>
          </nav>
        )}
      </section>
    </div>
  );
}
