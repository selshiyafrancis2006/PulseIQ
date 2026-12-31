import { useState } from "react";
import api from "../../services/api";
import ServiceStatusBadge from "./ServiceStatusBadge";
import WriteOnly from '../WriteOnly'

// Turns a list id ("monitor:1", "apm:2:api") into a group member.
function toMember(id) {
  const [type, number, ...rest] = id.split(":");

  if (type === "monitor") return { type, monitor_id: Number(number) };
  if (type === "host") return { type, host_id: Number(number) };

  return { type, host_id: Number(number), service_name: rest.join(":") };
}

const toId = (member) =>
  member.type === "monitor"
    ? `monitor:${member.monitor_id}`
    : member.type === "host"
      ? `host:${member.host_id}`
      : `apm:${member.host_id}:${member.service_name}`;

const button = "text-sm font-semibold text-emerald-400 hover:underline disabled:opacity-50";

export default function ServiceGroups({ groups, error, refresh, services }) {
  // null = form closed; { id: null } = new group.
  const [draft, setDraft] = useState(null);
  const [confirmId, setConfirmId] = useState(null);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");

  const run = async (request) => {
    setSaving(true);
    setFailure("");

    try {
      await request();
      setDraft(null);
      setConfirmId(null);
      refresh();
    } catch (err) {
      setFailure(err?.response?.data?.message || "Could not save the change.");
    } finally {
      setSaving(false);
    }
  };

  const save = () =>
    run(() => {
      const body = { name: draft.name, members: draft.members.map(toMember) };

      return draft.id
        ? api.put(`/service-health/groups/${draft.id}`, body)
        : api.post("/service-health/groups", body);
    });

  const toggle = (id) =>
    setDraft((current) => ({
      ...current,
      members: current.members.includes(id)
        ? current.members.filter((item) => item !== id)
        : [...current.members, id],
    }));

  return (
    <section aria-label="My services" className="bg-[#161B22] border border-gray-800 rounded-xl p-5 space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-semibold">My services</h2>
        <WriteOnly>
          <button type="button" className={button} onClick={() => setDraft({ id: null, name: "", members: [] })}>
            New service
          </button>
        </WriteOnly>
      </div>

      {error && <p className="text-sm text-yellow-200">Could not load your services.</p>}
      {failure && <p role="alert" className="text-sm text-red-300">{failure}</p>}
      {groups?.length === 0 && !draft && (
        <p className="text-sm text-gray-400">
          Group a monitor, APM service and host to see them as one service.
        </p>
      )}

      {groups?.map((group) => (
        <div key={group.id} className="bg-[#0D1117] rounded-lg p-4 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <h3 className="font-semibold truncate">{group.name}</h3>
            <ServiceStatusBadge status={group.status} />
          </div>
          <p className="text-sm text-gray-400">{group.reason}</p>
          <p className="text-sm text-gray-500">
            {group.members.map((m) => m.service?.name ?? "Unavailable").join(", ")}
          </p>
          <div className="flex gap-4">
            <WriteOnly>
              <button
                type="button"
                className={button}
                onClick={() => setDraft({ id: group.id, name: group.name, members: group.members.map(toId) })}
              >
                Edit
              </button>
            </WriteOnly>
            <WriteOnly>
              <button
                type="button"
                className={button}
                disabled={saving}
                onClick={() =>
                  confirmId === group.id
                    ? run(() => api.delete(`/service-health/groups/${group.id}`))
                    : setConfirmId(group.id)
                }
              >
                {confirmId === group.id ? "Confirm delete" : "Delete"}
              </button>
            </WriteOnly>
          </div>
        </div>
      ))}

      {draft && (
        <div className="space-y-3 border-t border-gray-800 pt-4">
          <input
            aria-label="Service name"
            placeholder="Service name"
            maxLength={120}
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            className="w-full max-w-md bg-[#0D1117] border border-gray-700 rounded-lg px-4 py-2"
          />
          <fieldset className="max-h-56 overflow-y-auto space-y-1">
            <legend className="text-sm text-gray-400 mb-2">Members</legend>
            {[
              ...services,
              // Members with no current data stay listed so they can be removed.
              ...draft.members
                .filter((id) => !services.some((service) => service.id === id))
                .map((id) => ({ id, name: id, type: "unavailable" })),
            ].map((service) => (
              <label key={service.id} className="flex gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={draft.members.includes(service.id)}
                  onChange={() => toggle(service.id)}
                />
                {service.name} ({service.type}
                {service.type === "apm" && service.description
                  ? ` · ${service.description.replace(/^Application service on /, "")}`
                  : ""}
)
              </label>
            ))}
          </fieldset>
          <div className="flex gap-4">
            <button type="button" className={button} disabled={saving || !draft.name.trim()} onClick={save}>
              Save
            </button>
            <button type="button" className={button} onClick={() => setDraft(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
