import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import AlertRuleCard from '../components/alertRules/AlertRuleCard';
import AlertRuleForm from '../components/alertRules/AlertRuleForm';
import ApmRuleForm from '../components/alertRules/ApmRuleForm';
import ProcessRuleForm from '../components/alertRules/ProcessRuleForm';
import ProcessRuleCard from '../components/alertRules/ProcessRuleCard';
import AlertRulesStats from '../components/alertRules/AlertRulesStats';
import AlertFilters from "../components/alertRules/AlertFilters";
import AlertSummary from "../components/alertRules/AlertSummary";
import { sortAlertRules } from "../utils/alertSort";
import useHosts from '../hooks/useHosts';
import useNotificationChannels from '../hooks/useNotificationChannels';
import { METRICS } from '../config/metricNames';

import {
  getAlertRules,
  createAlertRule,
  updateAlertRule,
  deleteAlertRule,
  getProcessRules,
  createProcessRule,
  updateProcessRule
} from '../services/alert.service';
import WriteOnly from '../components/WriteOnly'

export default function AlertRules() {
  const [searchParams] = useSearchParams();
  const [deepLinkApplied, setDeepLinkApplied] = useState(false);
  const [alertRules, setAlertRules] = useState([]);
  const [processRules, setProcessRules] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [sortBy, setSortBy] = useState("metric");
  const [severity, setSeverity] = useState("all");
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [showApmCreateForm, setShowApmCreateForm] = useState(false);
  const [showProcessCreateForm, setShowProcessCreateForm] = useState(false);
  const [editingRuleId, setEditingRuleId] = useState(null);
  const [editingProcessRuleId, setEditingProcessRuleId] = useState(null);
  const [pageError, setPageError] = useState("");
  const [processError, setProcessError] = useState("");

  const { hosts, error: hostsError } = useHosts();
  const { channels } = useNotificationChannels();

  useEffect(() => {
    let active = true;

    async function fetchRules() {
      const [alertResult, processResult] = await Promise.allSettled([
        getAlertRules(),
        getProcessRules()
      ]);

      if (!active) return;

      applyRules(alertResult, processResult);
    }

    function applyRules(alertResult, processResult) {
      if (alertResult.status === "fulfilled") {
        setAlertRules(alertResult.value);
        setPageError("");
      } else {
        console.error('Failed to fetch alert rules:', alertResult.reason);
        setPageError(alertResult.reason?.message || 'Failed to load alert rules.');
      }

      if (processResult.status === "fulfilled") {
        setProcessRules(processResult.value);
        setProcessError("");
      } else {
        console.error('Failed to fetch watched process rules:', processResult.reason);
        setProcessError(
          processResult.reason?.message || 'Failed to load watched process rules.'
        );
      }

      setLoading(false);
      }

    fetchRules();

    return () => {
      active = false;
    };
  }, []);

  // Open a rule from a typed Alert History URL once both rule lists load.
  // Done during render, once, so the form does not need a second effect pass.
  const applyRuleDeepLink = () => {
    const token = searchParams.get('rule') || '';
    const match = /^(alert|process):([1-9]\d*)$/.exec(token);
    if (!match) return;

    const idText = match[2];
    const id = Number(idText);
    if (!Number.isSafeInteger(id)) return;

    if (match[1] === 'process') {
      const linkedRule = processRules.find(
        (rule) => String(rule.id) === idText
      );

      if (linkedRule) {
        setEditingRuleId(null);
        setEditingProcessRuleId(linkedRule.id);
      }
      return;
    }

    const linkedRule = alertRules.find(
      (rule) => String(rule.id) === idText
    );

    if (linkedRule) {
      setEditingProcessRuleId(null);
      setEditingRuleId(linkedRule.id);
    }
  };

  if (!loading && !deepLinkApplied) {
    setDeepLinkApplied(true);
    applyRuleDeepLink();
  }
  const handleCreateRule = async (payload) => {
    const created = await createAlertRule(payload);
    setAlertRules((prev) => [...prev, created]);
    setShowCreateForm(false);
    setPageError("");
  };

  const handleUpdateRule = async (payload) => {
    const updated = await updateAlertRule(editingRuleId, payload);

    setAlertRules((prev) =>
      prev.map((rule) =>
        Number(rule.id) === Number(updated.id) ? updated : rule
      )
    );

    setEditingRuleId(null);
    setPageError("");
  };

  const handleDeleteRule = async (id) => {
    await deleteAlertRule(id);
    setAlertRules((prev) =>
      prev.filter((rule) => Number(rule.id) !== Number(id))
    );
    setPageError("");
  };

  const handleCreateProcessRule = async (payload) => {
    const created = await createProcessRule(payload);
    setProcessRules((prev) => [...prev, created]);
    setShowProcessCreateForm(false);
    setProcessError("");
  };

  const handleUpdateProcessRule = async (payload) => {
    const updated = await updateProcessRule(editingProcessRuleId, payload);

    setProcessRules((prev) =>
      prev.map((rule) =>
        Number(rule.id) === Number(updated.id) ? updated : rule
      )
    );

    setEditingProcessRuleId(null);
    setProcessError("");
  };

  const editingRule = alertRules.find(
    (rule) => Number(rule.id) === Number(editingRuleId)
  );
  const isEditingApmRule = Boolean(METRICS[editingRule?.metric_name]?.apm);

  const filteredRules = sortAlertRules(
    alertRules.filter((rule) => {
      const matchesSearch = (rule.metric_name || "")
        .toLowerCase()
        .includes(search.toLowerCase());

      const matchesFilter =
        filter === "all"
          ? true
          : filter === "enabled"
            ? rule.is_active
            : !rule.is_active;

      const matchesSeverity =
        severity === "all" ? true : rule.severity === severity;

      return matchesSearch && matchesFilter && matchesSeverity;
    }),
    sortBy
  );

  const filteredProcessRules = processRules.filter((rule) =>
    (rule.process_name || "").toLowerCase().includes(search.toLowerCase())
  );

  const summary = {
    total: filteredRules.length,
    enabled: filteredRules.filter((rule) => rule.is_active).length,
    disabled: filteredRules.filter((rule) => !rule.is_active).length,
    critical: filteredRules.filter((rule) => rule.severity === "critical").length,
    warning: filteredRules.filter((rule) => rule.severity === "warning").length
  };

  return (
    <div className="min-h-screen text-white">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-widest text-gray-400">
            Configuration
          </p>

          <h1 className="text-4xl font-bold mt-2">
            Alert Thresholds
          </h1>

          <p className="text-gray-400 mt-2">
            Configure thresholds for host metrics, applications and processes.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <WriteOnly>
            <button
              type="button"
              onClick={() => {
                setEditingRuleId(null);
                setShowApmCreateForm(false);
                setShowProcessCreateForm(false);
                setShowCreateForm((current) => !current);
                setPageError("");
              }}
              className="px-5 py-2.5 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white font-semibold"
            >
              {showCreateForm ? "Close Form" : "+ Create Rule"}
            </button>
          </WriteOnly>

          <WriteOnly>
            <button
              type="button"
              onClick={() => {
                setEditingRuleId(null);
                setShowCreateForm(false);
                setShowProcessCreateForm(false);
                setShowApmCreateForm((current) => !current);
                setPageError("");
              }}
              className="px-5 py-2.5 rounded-lg border border-emerald-700 text-emerald-400 hover:bg-emerald-950 font-semibold"
            >
              {showApmCreateForm ? "Close APM Form" : "+ Create APM Rule"}
            </button>
          </WriteOnly>

          <WriteOnly>
            <button
              type="button"
              onClick={() => {
                setEditingProcessRuleId(null);
                setShowCreateForm(false);
                setShowApmCreateForm(false);
                setShowProcessCreateForm((current) => !current);
                setProcessError("");
              }}
              className="px-5 py-2.5 rounded-lg border border-cyan-700 text-cyan-300 hover:bg-cyan-950 font-semibold"
            >
              {showProcessCreateForm ? "Close Process Form" : "+ Watch Process"}
            </button>
          </WriteOnly>
        </div>
      </div>

      {showCreateForm && (
        <div className="mb-6">
          <AlertRuleForm
            hosts={hosts}
            channels={channels}
            onSave={handleCreateRule}
            onCancel={() => setShowCreateForm(false)}
          />
        </div>
      )}

      {showApmCreateForm && (
        <div className="mb-6">
          <ApmRuleForm
            onCreated={(created) => {
              setAlertRules((prev) => [...prev, created]);
              setShowApmCreateForm(false);
              setPageError("");
            }}
            onCancel={() => setShowApmCreateForm(false)}
          />
        </div>
      )}

      {showProcessCreateForm && (
        <div className="mb-6">
          <ProcessRuleForm
            hosts={hosts}
            onSave={handleCreateProcessRule}
            onCancel={() => setShowProcessCreateForm(false)}
          />
        </div>
      )}

      {editingRuleId !== null && (
        <div className="mb-6">
          {isEditingApmRule ? (
            <ApmRuleForm
              key={editingRuleId}
              rule={editingRule}
              onSave={handleUpdateRule}
              onCancel={() => setEditingRuleId(null)}
            />
          ) : (
            <AlertRuleForm
              key={editingRuleId}
              rule={editingRule}
              hosts={hosts}
              channels={channels}
              onSave={handleUpdateRule}
              onCancel={() => setEditingRuleId(null)}
            />
          )}
        </div>
      )}

      {editingProcessRuleId !== null && (
        <div className="mb-6">
          <ProcessRuleForm
            key={editingProcessRuleId}
            rule={processRules.find(
              (rule) => Number(rule.id) === Number(editingProcessRuleId)
            )}
            hosts={hosts}
            onSave={handleUpdateProcessRule}
            onCancel={() => setEditingProcessRuleId(null)}
          />
        </div>
      )}

      {pageError && (
        <p role="alert" className="mb-5 text-sm text-red-400">
          {pageError}
        </p>
      )}

      {hostsError && (
        <p role="alert" className="mb-5 text-sm text-amber-400">
          Host list unavailable: {hostsError}
        </p>
      )}

      <AlertRulesStats rules={alertRules} />

      <AlertFilters
        search={search}
        setSearch={setSearch}
        filter={filter}
        setFilter={setFilter}
        severity={severity}
        setSeverity={setSeverity}
        sortBy={sortBy}
        setSortBy={setSortBy}
      />

      <AlertSummary summary={summary} />

      <div className="bg-[#1a1a1a] border border-[#2a2a2a] rounded-xl p-6 mb-8">
        <h2 className="text-xl font-semibold mb-5">Host & APM Rules</h2>

        {loading ? (
          <p className="text-gray-400">Loading...</p>
        ) : filteredRules.length === 0 ? (
          <p className="text-gray-400">
            No matching alert rules found.
          </p>
        ) : (
          filteredRules.map((rule) => (
            <AlertRuleCard
              key={rule.id}
              rule={rule}
              setAlertRules={setAlertRules}
              onEdit={() => {
                setShowCreateForm(false);
                setShowApmCreateForm(false);
                setShowProcessCreateForm(false);
                setEditingRuleId(rule.id);
              }}
              onDelete={() => handleDeleteRule(rule.id)}
            />
          ))
        )}
      </div>

      <div className="bg-[#1a1a1a] border border-[#2a2a2a] rounded-xl p-6">
        <div className="flex flex-wrap justify-between items-center gap-3 mb-5">
          <div>
            <h2 className="text-xl font-semibold">Watched Process Rules</h2>
            <p className="text-sm text-gray-400 mt-1">
              Monitor individual processes across your hosts.
            </p>
          </div>
          <span className="text-sm text-gray-400">
            {processRules.length} configured
          </span>
        </div>

        {processError && (
          <p role="alert" className="mb-4 text-sm text-amber-400">
            Process rules unavailable: {processError}
          </p>
        )}

        {loading ? (
          <p className="text-gray-400">Loading...</p>
        ) : filteredProcessRules.length === 0 ? (
          <p className="text-gray-400">
            {search
              ? "No matching watched-process rules found."
              : "No watched-process rules configured yet."}
          </p>
        ) : (
          filteredProcessRules.map((rule) => (
            <ProcessRuleCard
              key={rule.id}
              rule={rule}
              hosts={hosts}
              setProcessRules={setProcessRules}
              onEdit={() => {
                setShowCreateForm(false);
                setShowApmCreateForm(false);
                setShowProcessCreateForm(false);
                setEditingProcessRuleId(rule.id);
              }}
            />
          ))
        )}
      </div>
    </div>
  );
}