import { useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { API_BASE_URL } from '../config/api';

const ACTIONS = {
  confirm: { title: 'Confirm your subscription', button: 'Confirm subscription' },
  unsubscribe: { title: 'Unsubscribe from status updates', button: 'Unsubscribe' },
};

// Where the links in status page emails lead. Nothing happens until the button
// is pressed, because mail scanners open links.
export default function StatusEmailAction() {
  const { action } = useParams();
  const [search] = useSearchParams();
  const [result, setResult] = useState(null);
  const [sending, setSending] = useState(false);
  const copy = ACTIONS[action];

  const run = async () => {
    setSending(true);
    setResult(null);
    try {
      const response = await fetch(`${API_BASE_URL}/api/public/status/subscriptions/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: search.get('token') }),
      });
      const body = await response.json().catch(() => ({}));
      setResult({ ok: response.ok, message: body.message || 'Something went wrong. Try again.' });
    } catch {
      setResult({ ok: false, message: 'Could not reach the server. Try again.' });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0b0b0b] px-4 py-16 text-white">
      <main className="mx-auto max-w-md space-y-5 rounded-xl border border-[#292929] bg-[#141414] p-6">
        <h1 className="text-xl font-semibold">{copy?.title || 'Page not found'}</h1>
        {copy && !result?.ok && (
          <button type="button" onClick={run} disabled={sending}
            className="rounded-lg bg-emerald-500 px-5 py-3 text-sm font-semibold text-black disabled:opacity-50">
            {copy.button}
          </button>
        )}
        {result && (
          <p role={result.ok ? 'status' : 'alert'} className={result.ok ? 'text-emerald-300' : 'text-red-300'}>
            {result.message}
          </p>
        )}
      </main>
    </div>
  );
}
