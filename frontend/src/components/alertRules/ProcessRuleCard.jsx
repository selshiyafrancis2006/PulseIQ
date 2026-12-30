import { useState } from "react";
import {
  updateProcessRule,
  deleteProcessRule
} from "../../services/alert.service";
import WriteOnly from '../WriteOnly'

export default function ProcessRuleCard({
  rule,
  hosts = [],
  setProcessRules,
  onEdit
}) {
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");

  const host = hosts.find(
    (item) => Number(item.id) === Number(rule.host_id)
  );

  async function toggleRule() {
    try {
      setBusy(true);
      setError("");

      const updated = await updateProcessRule(rule.id, {
        is_active: !rule.is_active
      });

      setProcessRules((previous) =>
        previous.map((item) =>
          Number(item.id) === Number(updated.id) ? updated : item
        )
      );
    } catch (err) {
      setError(err.message || "Unable to update process rule.");
    } finally {
      setBusy(false);
    }
  }

  async function confirmAndDelete() {
    try {
      setBusy(true);
      setError("");

      await deleteProcessRule(rule.id);

      setProcessRules((previous) =>
        previous.filter((item) => Number(item.id) !== Number(rule.id))
      );
    } catch (err) {
      setError(err.message || "Unable to delete process rule.");
      setConfirmDelete(false);
    } finally {
      setBusy(false);
    }
  }

  const metricLabel = rule.metric_name === "cpu" ? "CPU usage" : "Memory usage";
  const unit = rule.metric_name === "cpu" ? "%" : "MB";

  return (
    <div className="bg-[#161616] border border-[#2a2a2a] rounded-xl p-5 mb-4 hover:border-emerald-500/40 transition-all">
      <div className="flex flex-wrap justify-between items-start gap-5">
        <div>
          <h3 className="text-lg font-semibold text-white">
            {rule.process_name}
          </h3>

          <p className="text-sm text-gray-400 mt-1">
            {metricLabel} {rule.operator} {rule.threshold} {unit}
          </p>

          <div className="flex flex-wrap gap-8 mt-5">
            <div>
              <p className="text-xs uppercase tracking-wider text-gray-500">Scope</p>
              <p className="mt-2 text-sm text-gray-200">
                {rule.host_id == null ? "All my hosts" : host?.name || `Host #${rule.host_id}`}
              </p>
            </div>

            <div>
              <p className="text-xs uppercase tracking-wider text-gray-500">Duration</p>
              <p className="mt-2 text-sm text-gray-200">
                {rule.duration} consecutive samples
              </p>
            </div>

            <div>
              <p className="text-xs uppercase tracking-wider text-gray-500">Status</p>
              <p className={`mt-2 font-semibold ${rule.is_active ? "text-emerald-400" : "text-red-400"}`}>
                {rule.is_active ? "Enabled" : "Disabled"}
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <WriteOnly>
            <button
              type="button"
              onClick={onEdit}
              disabled={busy}
              className="px-4 py-2 rounded-lg text-sm bg-[#292929] hover:bg-[#383838] text-gray-200 disabled:opacity-50"
            >
              Edit
            </button>
          </WriteOnly>

          <WriteOnly>
            <button
              type="button"
              onClick={toggleRule}
              disabled={busy}
              className="px-4 py-2 rounded-lg text-sm font-semibold disabled:opacity-50 bg-emerald-900 text-emerald-300 hover:bg-emerald-800"
            >
              {busy ? "Please wait..." : rule.is_active ? "Disable" : "Enable"}
            </button>
          </WriteOnly>

          <WriteOnly>
            <button
              type="button"
              onClick={() => setConfirmDelete((current) => !current)}
              disabled={busy}
              className="px-4 py-2 rounded-lg text-sm border border-red-900 text-red-300 hover:bg-red-950/40 disabled:opacity-50"
            >
              Delete
            </button>
          </WriteOnly>
        </div>
      </div>

      {confirmDelete && (
        <div className="mt-5 p-4 rounded-lg border border-red-900/70 bg-red-950/20">
          <p className="text-sm text-gray-200">
            Delete this watched-process rule? Existing alert history will remain.
          </p>
          <div className="flex gap-2 mt-3">
            <button
              type="button"
              onClick={confirmAndDelete}
              disabled={busy}
              className="px-4 py-2 rounded-lg bg-red-800 hover:bg-red-700 text-white text-sm disabled:opacity-50"
            >
              {busy ? "Deleting..." : "Confirm Delete"}
            </button>
            <button
              type="button"
              onClick={() => setConfirmDelete(false)}
              disabled={busy}
              className="px-4 py-2 rounded-lg bg-[#292929] hover:bg-[#383838] text-gray-200 text-sm"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {error && <p role="alert" className="mt-4 text-sm text-red-400">{error}</p>}
    </div>
  );
}