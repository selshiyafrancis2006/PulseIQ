import { useState } from "react";
import { getErrorMessage } from "../../hooks/useNotificationChannels";
import { formatDateTime } from "../../utils/dateTime";
import WriteOnly from '../WriteOnly'

function LastDelivery({ channel }) {
  if (!channel.last_delivery_at) {
    return <p className="text-xs text-gray-500">Nothing sent yet</p>;
  }

  const when = formatDateTime(channel.last_delivery_at);

  return channel.last_delivery_ok ? (
    <p className="text-xs text-gray-500">Last delivery succeeded {when}</p>
  ) : (
    <p className="break-words text-xs text-red-400">
      Last delivery failed {when}: {channel.last_delivery_error}
    </p>
  );
}

export default function ChannelStatus({ channel, onVerify, onResend }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  if (channel.verified !== false) return <LastDelivery channel={channel} />;

  const run = async (action, success) => {
    setBusy(true);
    setMessage("");

    try {
      await action();
      setMessage(success);
    } catch (err) {
      setMessage(getErrorMessage(err, "Something went wrong"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <p className="text-xs text-yellow-400">
        Not verified, so no alerts are sent. Enter the code emailed to this address.
      </p>
      <WriteOnly>
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            run(() => onVerify(channel.id, code.trim()), "");
          }}
        >
          <input
            aria-label="Verification code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            className="w-32 rounded-lg border border-[#2a2a2a] bg-[#0f0f0f] px-3 py-1.5 text-sm text-white outline-none focus:border-emerald-500"
          />
          <button
            type="submit"
            disabled={busy || code.trim().length !== 6}
            className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
          >
            Verify
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => run(() => onResend(channel.id), "Code sent")}
            className="rounded-md bg-[#2a2a2a] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
          >
            Resend code
          </button>
        </form>
      </WriteOnly>
      {message && <p className="text-xs text-gray-300">{message}</p>}
    </div>
  );
}
