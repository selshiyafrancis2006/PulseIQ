import { useState } from "react";
import { getErrorMessage } from "../../hooks/useNotificationChannels";
import WriteOnly from '../WriteOnly'

export default function WebhookSigning({ channel, onRotate }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const rotate = async () => {
    setBusy(true);
    setError("");

    try {
      await onRotate(channel.id);
      setConfirming(false);
    } catch (err) {
      setError(getErrorMessage(err, "Failed to generate a signing secret"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="text-gray-500">
        {channel.signed ? "Requests are signed" : "Requests are not signed"}
      </span>
      <WriteOnly>
        <button
          type="button"
          disabled={busy}
          onClick={() => (channel.signed && !confirming ? setConfirming(true) : rotate())}
          className="rounded-md bg-[#2a2a2a] px-3 py-1.5 font-semibold text-white hover:bg-[#333] disabled:opacity-50"
        >
          {!channel.signed ? "Generate secret" : confirming ? "Confirm: replace secret" : "Replace secret"}
        </button>
      </WriteOnly>
      {confirming && <span className="text-yellow-400">The old secret stops working at once.</span>}
      {error && <span className="text-red-400">{error}</span>}
    </div>
  );
}
