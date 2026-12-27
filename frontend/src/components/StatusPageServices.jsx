import { Link } from 'react-router-dom';

const fieldClass =
  'w-full rounded-lg border border-[#303030] bg-[#111] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500';
const moveClass =
  'rounded border border-[#383838] px-2 py-1 text-xs text-white hover:bg-[#202020] disabled:opacity-30';

// Chooses the services on the page. `selected` is in display order.
export default function StatusPageServices({ monitors, selected, onChange }) {
  const byId = new Map(monitors.map((monitor) => [Number(monitor.id), monitor]));
  const shown = selected.filter((service) => byId.has(service.id));
  const hidden = monitors.filter(
    (monitor) => !selected.some((service) => service.id === Number(monitor.id))
  );

  const edit = (id, field, value) =>
    onChange(selected.map((service) => (service.id === id ? { ...service, [field]: value } : service)));

  const move = (index, step) => {
    const next = [...shown];
    [next[index], next[index + step]] = [next[index + step], next[index]];
    onChange(next);
  };

  if (monitors.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-[#333] p-5 text-sm text-gray-400">
        You have no monitors yet. Create one in{' '}
        <Link to="/uptime" className="text-emerald-400 hover:underline">Uptime Monitoring</Link>.
      </p>
    );
  }

  return (
    <div className="space-y-5">
      {shown.length > 0 && (
        <ol className="space-y-3">
          {shown.map((service, index) => {
            const monitor = byId.get(service.id);
            return (
              <li key={service.id} className="rounded-lg border border-[#303030] p-4">
                <div className="flex items-center gap-3">
                  <label className="flex min-w-0 flex-1 items-center gap-3">
                    <input type="checkbox" className="accent-emerald-500" checked
                      onChange={() => onChange(shown.filter((item) => item.id !== service.id))} />
                    <span className="truncate text-sm text-white">{monitor.name}</span>
                  </label>
                  <button type="button" className={moveClass} disabled={index === 0}
                    aria-label={`Move ${monitor.name} up`} onClick={() => move(index, -1)}>↑</button>
                  <button type="button" className={moveClass} disabled={index === shown.length - 1}
                    aria-label={`Move ${monitor.name} down`} onClick={() => move(index, 1)}>↓</button>
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <label className="text-xs text-gray-400">
                    Public name
                    <input className={`${fieldClass} mt-1`} value={service.display_name} maxLength={80}
                      placeholder={monitor.name} aria-label={`Public name for ${monitor.name}`}
                      onChange={(event) => edit(service.id, 'display_name', event.target.value)} />
                  </label>
                  <label className="text-xs text-gray-400">
                    Group (optional)
                    <input className={`${fieldClass} mt-1`} value={service.group_name} maxLength={60}
                      placeholder="e.g. API" aria-label={`Group for ${monitor.name}`}
                      onChange={(event) => edit(service.id, 'group_name', event.target.value)} />
                  </label>
                </div>
              </li>
            );
          })}
        </ol>
      )}

      {hidden.length > 0 && (
        <div>
          <p className="text-xs text-gray-400">Not on the page</p>
          <div className="divide-y divide-[#292929]">
            {hidden.map((monitor) => (
              <label key={monitor.id} className="flex cursor-pointer items-center gap-3 py-3">
                <input type="checkbox" className="accent-emerald-500" checked={false}
                  onChange={() => onChange([...shown, { id: Number(monitor.id), display_name: '', group_name: '' }])} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-white">{monitor.name}</span>
                  <span className="mt-1 block truncate text-xs text-gray-400">{monitor.url}</span>
                </span>
              </label>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
