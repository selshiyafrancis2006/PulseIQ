import { useEffect, useState } from "react";
import api from "../../services/api";
import { startSession } from "../../utils/session";
import { getErrorMessage } from "../../hooks/useNotificationChannels";

const input =
  "w-full rounded-lg border border-[#2a2a2a] bg-[#0f0f0f] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500";
const button =
  "rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50";

function Field({ label, ...props }) {
  return (
    <label className="block text-xs text-gray-400">
      {label}
      <input required className={`mt-1 ${input}`} {...props} />
    </label>
  );
}

export default function TwoFactorSection() {
  const [enabled, setEnabled] = useState(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [setup, setSetup] = useState(null);
  const [recovery, setRecovery] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;

    Promise.resolve(api.get("/account/2fa"))
      .then((response) => {
        if (!cancelled && typeof response?.data?.enabled === "boolean") {
          setEnabled(response.data.enabled);
        }
      })
      .catch(() => {});

    return () => { cancelled = true; };
  }, []);

  if (enabled === null) return null;

  const send = async (event, path, body, done) => {
    event.preventDefault();
    setBusy(true);
    setError("");

    try {
      const { data } = await api.post(`/account/2fa/${path}`, body);
      setCode("");
      setPassword("");
      done(data);
    } catch (err) {
      setError(getErrorMessage(err, "Two-factor request failed"));
    } finally {
      setBusy(false);
    }
  };

  const passwordField = (
    <Field label="Your password" type="password" autoComplete="current-password"
      value={password} onChange={(e) => setPassword(e.target.value)} />
  );
  const codeField = (
    <Field label="Authentication code" autoComplete="one-time-code"
      value={code} onChange={(e) => setCode(e.target.value)} />
  );

  return (
    <div className="max-w-sm space-y-3">
      <h3 className="text-sm font-semibold text-white">Two-factor sign-in</h3>
      <p className="text-sm text-gray-400">
        {enabled ? "On. Signing in also needs a code from your authenticator app." : "Off."}
      </p>

      {recovery && (
        <div className="rounded-lg border border-amber-500/30 p-3 text-sm text-amber-200">
          <p>Save these recovery codes now. Each works once and they are not shown again.</p>
          <ul aria-label="Recovery codes" className="mt-2 grid grid-cols-2 font-mono">
            {recovery.map((item) => <li key={item}>{item}</li>)}
          </ul>
        </div>
      )}

      {!enabled && !setup && (
        <form className="space-y-3"
          onSubmit={(e) => send(e, "setup", { password }, setSetup)}>
          {passwordField}
          <button type="submit" disabled={busy} className={button}>Set up two-factor</button>
        </form>
      )}

      {!enabled && setup && (
        <form className="space-y-3"
          onSubmit={(e) => send(e, "enable", { code }, (data) => {
            startSession(data);
            setRecovery(data.recovery_codes);
            setSetup(null);
            setEnabled(true);
          })}>
          <p className="text-sm text-gray-400">
            Add this key to your authenticator app, or{" "}
            <a href={setup.otpauth_url} className="text-emerald-400 underline">open it on this device</a>,
            then enter the 6-digit code.
          </p>
          <code data-testid="two-factor-secret" className="block break-all text-sm text-white">
            {setup.secret}
          </code>
          {codeField}
          <button type="submit" disabled={busy} className={button}>Turn on</button>
        </form>
      )}

      {enabled && (
        <form className="space-y-3"
          onSubmit={(e) => send(e, "disable", { password, code }, () => {
            setRecovery(null);
            setEnabled(false);
          })}>
          {passwordField}
          {codeField}
          <button type="submit" disabled={busy} className={button}>Turn off two-factor</button>
        </form>
      )}

      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
    </div>
  );
}
