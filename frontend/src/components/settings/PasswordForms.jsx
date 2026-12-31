import { endSession } from '../../utils/session';
import { startSession } from '../../utils/session';
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import api from "../../services/api";
import { getErrorMessage } from "../../hooks/useNotificationChannels";

const input =
  "w-full rounded-lg border border-[#2a2a2a] bg-[#0f0f0f] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500";

function Field({ label, value, onChange, autoComplete }) {
  return (
    <label className="block text-xs text-gray-400">
      {label}
      <input
        type="password"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete={autoComplete}
        required
        className={`mt-1 ${input}`}
      />
    </label>
  );
}

export function ChangePasswordForm() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  const submit = async (event) => {
    event.preventDefault();
    setResult(null);

    if (next.length < 8) return setResult({ error: "Use at least 8 characters" });
    if (next !== confirm) return setResult({ error: "The new passwords do not match" });

    setBusy(true);

    try {
      const { data } = await api.post("/account/password", {
        current_password: current,
        new_password: next,
      });
      startSession(data);
      setCurrent("");
      setNext("");
      setConfirm("");
      setResult({ ok: "Password changed. Other sessions were signed out." });
    } catch (err) {
      setResult({ error: getErrorMessage(err, "Failed to change password") });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="max-w-sm space-y-3">
      <h3 className="text-sm font-semibold text-white">Change password</h3>
      <Field label="Current password" value={current} onChange={setCurrent} autoComplete="current-password" />
      <Field label="New password" value={next} onChange={setNext} autoComplete="new-password" />
      <Field label="Confirm new password" value={confirm} onChange={setConfirm} autoComplete="new-password" />
      {result?.error && <p className="text-sm text-red-400">{result.error}</p>}
      {result?.ok && <p className="text-sm text-emerald-400">{result.ok}</p>}
      <button
        type="submit"
        disabled={busy}
        className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
      >
        Update password
      </button>
    </form>
  );
}

export function DeleteAccountForm({ member = false }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError("");

    try {
      await api.delete("/account", { data: { password } });
      endSession();
      navigate("/login");
    } catch (err) {
      setError(getErrorMessage(err, "Failed to delete account"));
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="rounded-lg bg-red-600/10 px-4 py-2 text-sm font-semibold text-red-400 hover:bg-red-600/20"
      >
        Delete account
      </button>
    );
  }

  return (
    <form onSubmit={submit} className="max-w-sm space-y-3">
      <p className="text-sm text-red-400">
        {member
          ? "This removes your login. The team's data is kept."
          : "This permanently deletes your account, its team logins, hosts, monitors, alerts, logs and settings. It cannot be undone."}
      </p>
      <Field label="Password" value={password} onChange={setPassword} autoComplete="current-password" />
      {error && <p className="text-sm text-red-400">{error}</p>}
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={busy || !password}
          className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
        >
          Permanently delete
        </button>
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            setPassword("");
            setError("");
          }}
          className="rounded-lg bg-[#2a2a2a] px-4 py-2 text-sm font-semibold text-white"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
