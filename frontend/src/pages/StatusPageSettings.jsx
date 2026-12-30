import { useCallback, useEffect, useState } from 'react';
import { API_BASE_URL } from '../config/api';
import { apiFetch } from '../utils/apiFetch';
import StatusPageIncidents from '../components/StatusPageIncidents';
import StatusPageServices from '../components/StatusPageServices';
import StatusPageOptions from '../components/StatusPageOptions';
import { EMPTY_OPTIONS, toOptions } from '../utils/statusPageOptions';
import WriteOnly from '../components/WriteOnly'

const inputClass =
  'mt-2 w-full rounded-lg border border-[#303030] bg-[#111] px-4 py-3 text-sm text-white outline-none focus:border-emerald-500';

const toServices = (list = []) =>
  list.map((service) => ({
    id: Number(service.id),
    display_name: service.display_name || '',
    group_name: service.group_name || '',
  }));

export default function StatusPageSettings() {
  const [page, setPage] = useState(null);
  const [monitors, setMonitors] = useState([]);
  // Services on the page, in display order.
  const [selected, setSelected] = useState([]);
  const [slug, setSlug] = useState('');
  // What is saved, as opposed to what is ticked: incidents can only use these.
  const [savedIds, setSavedIds] = useState([]);
  const [title, setTitle] = useState('System Status');
  const [description, setDescription] = useState('');
  const [isPublic, setIsPublic] = useState(false);
  const [options, setOptions] = useState(EMPTY_OPTIONS);
  const [subscribers, setSubscribers] = useState({ available: false, count: 0 });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');

    try {
      const [pageResponse, monitorsResponse] = await Promise.all([
        apiFetch(`${API_BASE_URL}/api/status-pages`),
        apiFetch(`${API_BASE_URL}/api/monitors/status`),
      ]);

      const pageData = await pageResponse.json().catch(() => ({}));
      const monitorData = await monitorsResponse.json().catch(() => ({}));

      if (!pageResponse.ok) {
        throw new Error(pageData.message || pageData.error || 'Could not load status page settings.');
      }

      if (!monitorsResponse.ok) {
        throw new Error(monitorData.message || monitorData.error || 'Could not load monitors.');
      }

      setPage(pageData.page || null);
      setTitle(pageData.page?.title || 'System Status');
      setDescription(pageData.page?.description || '');
      setIsPublic(Boolean(pageData.page?.is_public));
      setSelected(toServices(pageData.monitors));
      setSlug(pageData.page?.slug || '');
      setSavedIds((pageData.monitor_ids || []).map(Number));
      setMonitors(Array.isArray(monitorData) ? monitorData : []);
      setOptions(toOptions(pageData.page));
      setSubscribers({
        available: Boolean(pageData.email_available),
        count: pageData.subscriber_count || 0,
      });
    } catch (err) {
      setError(err.message || 'Unable to load status page settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const save = async (event) => {
    event.preventDefault();
    const address = slug.trim().toLowerCase();
    if (page?.slug && address && address !== page.slug &&
        !window.confirm('Change the page address? Links to the old address will stop working.')) {
      return;
    }
    setSaving(true);
    setError('');
    setNotice('');

    try {
      const response = await apiFetch(`${API_BASE_URL}/api/status-pages`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim(),
          is_public: isPublic,
          slug: address,
          monitors: selected,
          ...options,
        }),
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(data.message || data.error || 'Could not save status page.');
      }

      setPage(data.page || null);
      setSelected(toServices(data.monitors));
      setSlug(data.page?.slug || '');
      setSavedIds((data.monitor_ids || []).map(Number));
      setOptions(toOptions(data.page));
      setNotice('Status page settings saved.');
    } catch (err) {
      setError(err.message || 'Unable to save settings.');
    } finally {
      setSaving(false);
    }
  };

  const publicUrl = page?.slug
    ? `${window.location.origin}/status/${page.slug}`
    : '';

  const copyUrl = async () => {
    try {
      await navigator.clipboard.writeText(publicUrl);
      setNotice('Public URL copied.');
      setError('');
    } catch {
      setError('Could not copy automatically. Select and copy the URL instead.');
    }
  };

  if (loading) {
    return <div className="text-sm text-gray-400">Loading status page settings...</div>;
  }

  return (
    <div className="mx-auto max-w-4xl space-y-7">
      <header>
        <p className="text-sm text-emerald-400">PUBLIC STATUS</p>
        <h1 className="mt-2 text-3xl font-semibold text-white">Status page</h1>
        <p className="mt-2 text-sm text-gray-400">
          Publish a public view of the monitors you choose. Visitors do not need a PulseIQ account.
        </p>
      </header>

      {error && (
        <div role="alert" className="rounded-lg border border-red-900 bg-red-950/40 p-4 text-sm text-red-300">
          {error}
        </div>
      )}

      {notice && (
        <div role="status" className="rounded-lg border border-emerald-900 bg-emerald-950/30 p-4 text-sm text-emerald-300">
          {notice}
        </div>
      )}

      <form onSubmit={save} className="space-y-6">
        <section className="space-y-5 rounded-xl border border-[#292929] bg-[#141414] p-6">
          <h2 className="text-lg font-medium text-white">Page details</h2>

          <label className="block text-sm text-gray-300">
            Page title
            <input
              className={inputClass}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={120}
              required
            />
          </label>

          <label className="block text-sm text-gray-300">
            Description
            <textarea
              className={inputClass}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              maxLength={500}
              rows={3}
              placeholder="Updates about service availability and incidents."
            />
            <span className="mt-1 block text-xs text-gray-400">
              {description.length}/500 characters
            </span>
          </label>

          <label className="block text-sm text-gray-300">
            Page address
            <span className="flex items-center gap-2">
              <span className="mt-2 text-gray-400">/status/</span>
              <input
                className={inputClass}
                value={slug}
                onChange={(event) => setSlug(event.target.value.toLowerCase())}
                maxLength={64}
                placeholder="acme"
                aria-label="Page address"
              />
            </span>
            <span className="mt-1 block text-xs text-gray-400">
              3-50 lowercase letters, numbers or hyphens. Leave empty to keep the current or generated address.
            </span>
          </label>

          <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-[#303030] p-4">
            <input
              type="checkbox"
              className="mt-1 accent-emerald-500"
              checked={isPublic}
              onChange={(event) => setIsPublic(event.target.checked)}
            />
            <span>
              <span className="block text-sm font-medium text-white">Publish status page</span>
              <span className="mt-1 block text-sm text-gray-400">
                Anyone with the public URL can view the selected monitor statuses.
              </span>
            </span>
          </label>
        </section>

        <section className="rounded-xl border border-[#292929] bg-[#141414] p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-medium text-white">Monitors to display</h2>
              <p className="mt-1 text-sm text-gray-400">
                Choose what visitors see, the public name of each service, and the order.
              </p>
            </div>
            <span className="text-sm text-gray-400">{selected.length} selected</span>
          </div>

          <StatusPageServices monitors={monitors} selected={selected} onChange={setSelected} />
        </section>

        <StatusPageOptions options={options} onChange={setOptions} subscribers={subscribers} />

        <div className="flex flex-wrap items-center gap-3">
          <WriteOnly>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-emerald-500 px-5 py-3 text-sm font-semibold text-black transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save settings'}
            </button>
          </WriteOnly>

          {page?.slug && (
            <button
              type="button"
              onClick={copyUrl}
              disabled={!publicUrl}
              className="rounded-lg border border-[#383838] px-5 py-3 text-sm text-white hover:bg-[#202020]"
            >
              Copy public URL
            </button>
          )}

          {page?.slug && (
            <a
              href="/status-page/preview"
              target="_blank"
              rel="noreferrer"
              className="text-sm text-sky-400 hover:underline"
            >
              Preview saved page
            </a>
          )}

          {page?.slug && page.is_public && (
            <a
              href={publicUrl}
              target="_blank"
              rel="noreferrer"
              className="text-sm text-emerald-400 hover:underline"
            >
              Open public page
            </a>
          )}
        </div>

        {page?.slug && (
          <div className="rounded-lg border border-[#292929] bg-[#101010] p-4">
            <p className="text-xs text-gray-400">Your status page URL</p>
            <p className="mt-2 break-all text-sm text-gray-200">{publicUrl}</p>
            {!isPublic && (
              <p className="mt-2 text-xs text-amber-400">
                This page is currently private. Save with publishing enabled to make it accessible.
              </p>
            )}
          </div>
        )}
      </form>

      {page && (
        <StatusPageIncidents
          monitors={monitors.filter((monitor) => savedIds.includes(Number(monitor.id)))}
        />
      )}
    </div>
  );
}

