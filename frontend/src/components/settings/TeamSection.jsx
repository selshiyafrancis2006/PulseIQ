import { useEffect, useState } from "react";

import SettingsBlock from "./SettingsBlock";
import api from "../../services/api";
import { getErrorMessage } from "../../hooks/useNotificationChannels";
import { signedIn } from "../../utils/session";

const input =
  "w-full rounded-lg border border-[#2a2a2a] bg-[#0f0f0f] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500";

const EMPTY = { email: "", password: "", role: "viewer", current_password: "" };

function TeamMembers() {
  const [members, setMembers] = useState([]);
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;

    api
      .get("/account/team")
      .then(({ data }) => active && setMembers(Array.isArray(data) ? data : []))
      .catch((err) => active && setError(getErrorMessage(err, "Failed to load the team")));

    return () => {
      active = false;
    };
  }, []);

  const field = (name) => ({
    value: form[name],
    onChange: (event) => setForm((current) => ({ ...current, [name]: event.target.value })),
    className: `mt-1 ${input}`,
    required: true,
  });

  const add = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError("");

    try {
      const { data } = await api.post("/account/team", form);
      setMembers((list) => [...list, data]);
      setForm(EMPTY);
    } catch (err) {
      setError(getErrorMessage(err, "Failed to add the team member"));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id) => {
    setError("");

    try {
      await api.delete(`/account/team/${id}`);
      setMembers((list) => list.filter((member) => member.id !== id));
    } catch (err) {
      setError(getErrorMessage(err, "Failed to remove the team member"));
    }
  };

  return (
    <div className="space-y-5">
      {members.length > 0 && (
        <ul className="divide-y divide-[#2a2a2a]">
          {members.map((member) => (
            <li key={member.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
              <span className="min-w-0 break-all text-sm text-white">
                {member.email} <span className="text-gray-400">({member.role})</span>
              </span>
              <button
                type="button"
                onClick={() => remove(member.id)}
                aria-label={`Remove ${member.email}`}
                className="rounded-lg bg-red-600/10 px-3 py-1 text-sm font-semibold text-red-400 hover:bg-red-600/20"
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={add} className="max-w-sm space-y-3">
        <label className="block text-xs text-gray-400">
          Member email
          <input type="email" autoComplete="off" {...field("email")} />
        </label>
        <label className="block text-xs text-gray-400">
          Temporary password
          <input type="password" autoComplete="new-password" minLength={8} {...field("password")} />
        </label>
        <label className="block text-xs text-gray-400">
          Access
          <select {...field("role")}>
            <option value="viewer">Viewer (read-only)</option>
            <option value="editor">Editor (can change monitoring)</option>
          </select>
        </label>
        <label className="block text-xs text-gray-400">
          Your password
          <input type="password" autoComplete="current-password" {...field("current_password")} />
        </label>
        {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
        <button
          type="submit"
          disabled={busy}
          className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
        >
          Add member
        </button>
      </form>
    </div>
  );
}

export default function TeamSection() {
  if (signedIn().role !== "owner") return null;

  return (
    <SettingsBlock
      title="Team"
      description="Give others their own login to this account's monitoring."
    >
      <TeamMembers />
    </SettingsBlock>
  );
}
