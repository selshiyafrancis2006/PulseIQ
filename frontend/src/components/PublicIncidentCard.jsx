import { formatDateTime } from '../utils/dateTime';

const formatWhen = (value) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unknown' : formatDateTime(date);
};

export default function IncidentCard({ incident }) {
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
            <p className="mt-1 text-xs text-gray-500">{formatWhen(update.created_at)}</p>
          </div>
        ))}
      </div>
    </article>
  );
}
