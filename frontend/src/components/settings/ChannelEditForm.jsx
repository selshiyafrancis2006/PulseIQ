import { useState } from "react";
import { getErrorMessage } from "../../hooks/useNotificationChannels";

const input =
  "w-full rounded-lg border border-[#2a2a2a] bg-[#0f0f0f] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500";

export default function ChannelEditForm({ channel, emailEnabled, onSave, onClose }) {
  const [name, setName] = useState(channel.name);
  const [destination, setDestination] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const isEmail = channel.type === "email";

  const submit = async (event) => {
    event.preventDefault();
    if (!name.trim()) return setError("Name is required");

    const changes = { name: name.trim() };
    // Saved destinations are never shown again, so blank keeps the current one.
    if (destination.trim()) changes[isEmail ? "email" : "url"] = destination.trim();

    setSaving(true);
    setError("");

    try {
      const saved = await onSave(channel.id, changes);
      if (saved?.verification_error) {
        setError(saved.verification_error);
        setDestination("");
      } else {
        onClose();
      }
    } catch (err) {
      setError(getErrorMessage(err, "Failed to save channel"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-3">
      <input
        aria-label="Channel name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        maxLength={100}
        className={input}
      />
      <input
        aria-label="New destination"
        type={isEmail ? "email" : "password"}
        value={destination}
        onChange={(e) => setDestination(e.target.value)}
        disabled={isEmail && !emailEnabled}
        autoComplete="off"
        placeholder={`New ${isEmail ? "email address" : "webhook URL"} (blank keeps the current one)`}
        className={input}
      />
      {error && <p className="text-sm text-red-400">{error}</p>}
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={saving}
          className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
        >
          {saving ? "Saving..." : "Save changes"}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md bg-[#2a2a2a] px-3 py-1.5 text-xs font-semibold text-white"
        >
          Close
        </button>
      </div>
    </form>
  );
}
