import { useState } from 'react';
import { API_BASE_URL } from '../config/api';
import { accentColours } from '../utils/accent';

export default function SubscribeForm({ slug, accentColor, disabled = false }) {
  const [email, setEmail] = useState('');
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState(null);
  const { accent, onAccent } = accentColours(accentColor);

  const submit = async (event) => {
    event.preventDefault();
    setSending(true);
    setResult(null);
    try {
      const response = await fetch(
        `${API_BASE_URL}/api/public/status/${encodeURIComponent(slug)}/subscribers`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: email.trim() }),
        }
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message || 'Could not subscribe.');
      setResult({ ok: true, message: body.message });
      setEmail('');
    } catch (err) {
      setResult({
        ok: false,
        message: err instanceof TypeError ? 'Could not subscribe. Check your connection.' : err.message,
      });
    } finally {
      setSending(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-2">
      <label htmlFor="subscribe-email" className="block text-sm text-gray-300">
        Get incident updates by email
      </label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input id="subscribe-email" type="email" required maxLength={254} autoComplete="email"
          value={email} onChange={(event) => setEmail(event.target.value)}
          className="w-full min-w-0 rounded-lg border border-[#555] bg-[#111] px-3 py-2 text-sm text-white" />
        <button type="submit" disabled={sending || disabled}
          className="shrink-0 rounded-lg px-4 py-2 text-sm font-semibold disabled:opacity-50"
          style={{ backgroundColor: accent, color: onAccent }}>
          {sending ? 'Subscribing...' : 'Subscribe'}
        </button>
      </div>
      {result && (
        <p role={result.ok ? 'status' : 'alert'} className={`text-sm ${result.ok ? 'text-emerald-300' : 'text-red-300'}`}>
          {result.message}
        </p>
      )}
    </form>
  );
}
