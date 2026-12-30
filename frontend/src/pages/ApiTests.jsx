import { signedIn } from '../utils/session'
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '../utils/apiFetch';
import StepEditor from '../components/apiTests/StepEditor';
import ScheduleSettings from '../components/apiTests/ScheduleSettings';
import TrendPanel from '../components/apiTests/TrendPanel';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock3,
  Code2,
  History,
  KeyRound,
  LoaderCircle,
  Play,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  XCircle,
} from 'lucide-react';
import { API, NEW_STEP, DEFAULT_SCHEDULE, scheduleOf, prettyJson, formatDate, duration, runSummary, readResponse } from '../components/apiTests/apiTestFormat'
import { FieldLabel, StatusPill, StepResult } from '../components/apiTests/RunResult.jsx'
import WriteOnly from '../components/WriteOnly'

export default function ApiTests() {
  const [tests, setTests] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [name, setName] = useState('');
  const [stepsText, setStepsText] = useState(prettyJson([NEW_STEP]));
  const [runs, setRuns] = useState([]);
  const [selectedRun, setSelectedRun] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [isNew, setIsNew] = useState(false);
  const [baseline, setBaseline] = useState({
    name: '',
    stepsText: prettyJson([NEW_STEP]),
  });
  const [secretNames, setSecretNames] = useState([]);
  // name -> new value, or null when the secret is to be removed on save.
  const [secretChanges, setSecretChanges] = useState({});
  const [newSecret, setNewSecret] = useState({ name: '', value: '' });
  const [warnings, setWarnings] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [schedule, setSchedule] = useState(DEFAULT_SCHEDULE);
  const [baselineSchedule, setBaselineSchedule] = useState(DEFAULT_SCHEDULE);
  const [editorMode, setEditorMode] = useState('form');
  // Changes whenever the form editor must be rebuilt from the JSON text.
  const [editorKey, setEditorKey] = useState(0);
  const [formError, setFormError] = useState('');

  const dirty =
    name !== baseline.name ||
    stepsText !== baseline.stepsText ||
    formError !== '' ||
    JSON.stringify(schedule) !== JSON.stringify(baselineSchedule) ||
    Object.keys(secretChanges).length > 0 ||
    newSecret.name.trim() !== '' ||
    newSecret.value !== '';

  // Closing or reloading the tab with unsaved edits asks first.
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (event) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  function confirmDiscard() {
    return !dirty ||
      window.confirm('You have unsaved changes that will be lost. Continue?');
  }

  const resetEditor = useCallback((nextSchedule) => {
    setSchedule(nextSchedule);
    setBaselineSchedule(nextSchedule);
    setFormError('');
    setEditorKey((key) => key + 1);
  }, []);

  const applyTest = useCallback((test) => {
    const text = prettyJson(test.steps);
    setSelectedId(test.id);
    setName(test.name);
    setStepsText(text);
    setBaseline({ name: test.name, stepsText: text });
    setSecretNames(test.secret_names ?? []);
    setSecretChanges({});
    setNewSecret({ name: '', value: '' });
    setWarnings(test.warnings ?? []);
    setIsNew(false);
    resetEditor(scheduleOf(test));
  }, [resetEditor]);

  const applyBlank = useCallback((asNew) => {
    const text = prettyJson([NEW_STEP]);
    setSelectedId(null);
    setName('');
    setStepsText(text);
    setBaseline({ name: '', stepsText: text });
    setSecretNames([]);
    setSecretChanges({});
    setNewSecret({ name: '', value: '' });
    setWarnings([]);
    setIsNew(asNew);
    resetEditor(DEFAULT_SCHEDULE);
  }, [resetEditor]);

  // loadTests must not change identity when the selection changes, or the
  // mount effect below re-runs and snaps the form back to an existing test.
  const selectedIdRef = useRef(null);
  const isNewRef = useRef(false);

  useEffect(() => {
    selectedIdRef.current = selectedId;
    isNewRef.current = isNew;
  }, [selectedId, isNew]);

  const request = useCallback(async (path, options) => {
    const response = await apiFetch(`${API}${path}`, options);
    const data = await readResponse(response);

    if (!response.ok) {
      throw new Error(data?.error || `Request failed (${response.status})`);
    }

    return data;
  }, []);

  const loadTests = useCallback(async (preferredId) => {
    setLoading(true);
    setError('');

    try {
      const data = await request('');
      setTests(data);

      // Refreshing while a new, unsaved test is open only updates the list.
      if (preferredId === undefined && isNewRef.current) return;

      const targetId = preferredId === undefined
        ? selectedIdRef.current
        : preferredId;
      const selected = data.find((test) => String(test.id) === String(targetId))
        ?? data[0]
        ?? null;

      if (selected) {
        applyTest(selected);
      } else {
        setRuns([]);
        setSelectedRun(null);
        applyBlank(false);
      }
    } catch (err) {
      setError(err.message || 'Unable to load API tests.');
    } finally {
      setLoading(false);
    }
  }, [request, applyTest, applyBlank]);

  const loadRuns = useCallback(async (id, cursor) => {
    if (!id) {
      setRuns([]);
      setSelectedRun(null);
      setNextCursor(null);
      return;
    }

    try {
      const query = cursor ? `?before=${encodeURIComponent(cursor)}` : '';
      const data = await request(`/${id}/runs${query}`);
      const page = Array.isArray(data?.runs) ? data.runs : [];

      setRuns((current) => (cursor ? [...current, ...page] : page));
      setNextCursor(data?.next_cursor ?? null);

      if (!cursor) {
        setSelectedRun((current) =>
          current ? page.find((run) => run.id === current.id) ?? current : null
        );
      }
    } catch (err) {
      setError(err.message || 'Unable to load run history.');
    }
  }, [request]);

  async function loadMoreRuns() {
    if (!selectedId || !nextCursor) return;
    setLoadingMore(true);
    try {
      await loadRuns(selectedId, nextCursor);
    } finally {
      setLoadingMore(false);
    }
  }

  useEffect(() => {
    loadTests();
  }, [loadTests]);

  useEffect(() => {
    if (selectedId && !isNew) loadRuns(selectedId);
    else {
      setRuns([]);
      setSelectedRun(null);
      setNextCursor(null);
    }
  }, [selectedId, isNew, loadRuns]);

  function chooseTest(test) {
    if (!confirmDiscard()) return;
    applyTest(test);
    setSelectedRun(null);
    setError('');
    setNotice('');
  }

  function startNewTest() {
    if (!confirmDiscard()) return;
    applyBlank(true);
    setRuns([]);
    setNextCursor(null);
    setSelectedRun(null);
    setError('');
    setNotice('');
  }

  function queueSecret() {
    const secretName = newSecret.name.trim();
    if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(secretName)) {
      setError('Secret names start with a letter and may contain letters, digits and underscores.');
      return;
    }
    if (!newSecret.value) {
      setError('Enter a value for the secret variable.');
      return;
    }
    setSecretChanges((current) => ({ ...current, [secretName]: newSecret.value }));
    setNewSecret({ name: '', value: '' });
    setError('');
  }

  function markSecretRemoved(secretName) {
    setSecretChanges((current) => ({ ...current, [secretName]: null }));
  }

  function undoSecretChange(secretName) {
    setSecretChanges((current) => {
      const { [secretName]: _removed, ...rest } = current;
      return rest;
    });
  }

  function addStep() {
    try {
      const steps = JSON.parse(stepsText);
      if (!Array.isArray(steps)) throw new Error('Steps must be a JSON array.');
      if (steps.length >= 10) throw new Error('A test can contain at most 10 steps.');
      setStepsText(prettyJson([...steps, { ...NEW_STEP }]));
      setError('');
    } catch (err) {
      setError(`Cannot add a step: ${err.message}`);
    }
  }

  async function saveTest(event) {
    event.preventDefault();
    setError('');
    setNotice('');

    if (formError) {
      setError(formError);
      return;
    }

    let steps;
    try {
      steps = JSON.parse(stepsText);
    } catch {
      setError('Steps are not valid JSON. Check the editor and try again.');
      return;
    }

    if (!Array.isArray(steps) || steps.length < 1 || steps.length > 10) {
      setError('Steps must be a JSON array containing between 1 and 10 steps.');
      return;
    }

    if (!name.trim()) {
      setError('Enter a name for this API test.');
      return;
    }

    const pendingSecrets = { ...secretChanges };
    if (newSecret.name.trim() || newSecret.value) {
      if (!newSecret.name.trim() || !newSecret.value) {
        setError('Enter both a name and a value for the new secret variable, or clear both fields.');
        return;
      }
      pendingSecrets[newSecret.name.trim()] = newSecret.value;
    }

    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        steps,
        ...schedule,
        ...(Object.keys(pendingSecrets).length ? { secrets: pendingSecrets } : {}),
      };
      const saved = isNew
        ? await request('', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          })
        : await request(`/${selectedId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });

      setNotice('API test saved.');
      setIsNew(false);
      await loadTests(saved.id);
      setSelectedId(saved.id);
    } catch (err) {
      setError(err.message || 'Unable to save this API test.');
    } finally {
      setSaving(false);
    }
  }

  async function runTest() {
    if (!selectedId || isNew) {
      setError('Save this test before running it.');
      return;
    }

    if (
      dirty &&
      !window.confirm(
        'You have unsaved changes. Running uses the last saved version of this test, not what is in the editor. Run anyway?'
      )
    ) {
      return;
    }

    setRunning(true);
    setError('');
    setNotice('');
    setSelectedRun(null);

    try {
      const result = await request(`/${selectedId}/run`, { method: 'POST' });
      setSelectedRun(result);
      setNotice(result.status === 'passed'
        ? 'All steps passed.'
        : `Test failed${result.failed_step ? ` at step ${result.failed_step}` : ''}.`);
      await loadRuns(selectedId);
      setSelectedRun(result);
    } catch (err) {
      setError(err.message || 'Unable to run this API test.');
    } finally {
      setRunning(false);
    }
  }

  async function deleteTest() {
    if (!selectedId || isNew) return;
    if (!window.confirm('Delete this API test and its associated run history?')) return;

    setError('');
    setNotice('');

    try {
      await request(`/${selectedId}`, { method: 'DELETE' });
      setNotice('API test deleted.');
      setSelectedId(null);
      await loadTests(null);
    } catch (err) {
      setError(err.message || 'Unable to delete this API test.');
    }
  }

  return (
    <div className="space-y-6 text-white">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="mb-2 flex items-center gap-2 text-emerald-400">
            <Code2 size={20} />
            <span className="text-sm font-semibold uppercase tracking-wider">
              Monitoring
            </span>
          </div>
          <h1 className="text-3xl font-bold">API Tests</h1>
          <p className="mt-2 max-w-2xl text-gray-400">
            Define multi-step HTTP checks, assert responses, extract values,
            and inspect execution history.
          </p>
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => {
              if (confirmDiscard()) loadTests();
            }}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-gray-200 hover:bg-white/10 disabled:opacity-50"
          >
            <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
            Refresh
          </button>
          <WriteOnly>
            <button
              type="button"
              onClick={startNewTest}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-black hover:bg-emerald-400"
            >
              <Plus size={16} />
              New test
            </button>
          </WriteOnly>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[280px_minmax(0,1fr)]">
        <aside className="h-fit rounded-xl border border-white/10 bg-[#111315] p-4">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="font-semibold">Saved tests</h2>
            <span className="rounded-md bg-white/5 px-2 py-1 text-xs text-gray-400">
              {tests.length}
            </span>
          </div>

          {loading && tests.length === 0 ? (
            <div className="flex items-center gap-2 py-8 text-sm text-gray-400">
              <LoaderCircle size={16} className="animate-spin" />
              Loading tests…
            </div>
          ) : tests.length === 0 ? (
            <div className="rounded-lg border border-dashed border-white/10 px-3 py-6 text-center">
              <Code2 size={24} className="mx-auto mb-2 text-gray-500" />
              <p className="text-sm text-gray-300">No API tests yet</p>
              <p className="mt-1 text-xs text-gray-500">
                Create a test to begin checking an endpoint.
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {tests.map((test) => (
                <button
                  type="button"
                  key={test.id}
                  onClick={() => chooseTest(test)}
                  className={`w-full rounded-lg border p-3 text-left transition ${
                    !isNew && String(selectedId) === String(test.id)
                      ? 'border-emerald-500/40 bg-emerald-500/10'
                      : 'border-white/5 bg-white/[0.02] hover:bg-white/[0.06]'
                  }`}
                >
                  <span className="block truncate text-sm font-medium text-gray-100">
                    {test.name}
                  </span>
                  <span className="mt-1 block text-xs text-gray-500">
                    {Array.isArray(test.steps) ? test.steps.length : 0} steps
                    {test.schedule_enabled ? ' · Scheduled' : ''}
                  </span>
                  {test.is_failing && (
                    <span className="mt-1 block text-xs font-medium text-red-400">
                      Failing
                    </span>
                  )}
                  <span className="mt-2 block text-xs text-gray-500">
                    Updated {formatDate(test.updated_at)}
                  </span>
                </button>
              ))}
            </div>
          )}
        </aside>

        <div className="min-w-0 space-y-6">
          {(error || notice) && (
            <div className={`rounded-lg border px-4 py-3 text-sm ${
              error
                ? 'border-red-500/30 bg-red-500/10 text-red-300'
                : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
            }`}>
              {error || notice}
            </div>
          )}

          <form
            onSubmit={saveTest}
            className="rounded-xl border border-white/10 bg-[#111315] p-5"
          >
            {/* A viewer can read a test but not change or run it. */}
            <fieldset disabled={signedIn().role === 'viewer'} className="min-w-0 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold">
                  {isNew ? 'Create API test' : name || 'Test configuration'}
                </h2>
                <p className="mt-1 text-sm text-gray-400">
                  Build each request with the form, or edit the JSON directly.
                </p>
              </div>
              <div className="flex items-center gap-2">
                {dirty && !isNew && (
                  <span className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-300">
                    Unsaved changes
                  </span>
                )}
                <span className="rounded-md border border-white/10 px-2.5 py-1 text-xs text-gray-400">
                  {isNew ? 'Unsaved' : `Test #${selectedId ?? '—'}`}
                </span>
              </div>
            </div>

            <div>
              <FieldLabel>Test name</FieldLabel>
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={100}
                required
                placeholder="e.g. Public API availability"
                className="w-full rounded-lg border border-white/10 bg-[#090a0b] px-3 py-2.5 text-sm text-white outline-none focus:border-emerald-500"
              />
            </div>

            <div>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <FieldLabel>Steps</FieldLabel>
                <div className="flex flex-wrap gap-2">
                  {[['form', 'Form'], ['json', 'JSON (advanced)']].map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      aria-pressed={editorMode === mode}
                      onClick={() => {
                        if (mode === editorMode) return;
                        // Leaving the form drops what could not be converted.
                        if (formError && !window.confirm(`${formError} Discard that change?`)) return;
                        setFormError('');
                        setEditorKey((key) => key + 1);
                        setEditorMode(mode);
                      }}
                      className={`rounded-md border px-2.5 py-1.5 text-xs ${
                        editorMode === mode
                          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                          : 'border-white/10 text-gray-300 hover:bg-white/5'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                  {editorMode === 'json' && (
                    <WriteOnly>
                      <button
                        type="button"
                        onClick={addStep}
                        className="inline-flex items-center gap-1.5 rounded-md border border-white/10 px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/5"
                      >
                        <Plus size={14} />
                        Add step
                      </button>
                    </WriteOnly>
                  )}
                </div>
              </div>

              {editorMode === 'form' ? (
                <StepEditor
                  key={editorKey}
                  text={stepsText}
                  onChange={(text, problem) => {
                    if (text !== null) setStepsText(text);
                    setFormError(problem);
                  }}
                />
              ) : (
                <textarea
                  value={stepsText}
                  onChange={(event) => setStepsText(event.target.value)}
                  spellCheck={false}
                  rows={18}
                  required
                  className="w-full resize-y rounded-lg border border-white/10 bg-[#090a0b] p-4 font-mono text-sm leading-6 text-emerald-100 outline-none focus:border-emerald-500"
                  aria-label="API test steps JSON"
                />
              )}
              {formError && (
                <p role="alert" className="mt-2 text-xs text-red-300">{formError}</p>
              )}
              <p className="mt-2 text-xs leading-5 text-gray-500">
                Up to 10 steps. Use <code className="text-gray-300">{'{{variableName}}'}</code> to
                reuse values extracted by earlier steps or secret variables.
              </p>

              {warnings.length > 0 && (
                <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                  <AlertTriangle size={15} className="mt-0.5 shrink-0" />
                  <ul className="space-y-1">
                    {warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            <div>
              <div className="mb-2 flex items-center gap-2">
                <KeyRound size={15} className="text-emerald-400" />
                <FieldLabel>Secret variables</FieldLabel>
              </div>
              <p className="mb-3 text-xs leading-5 text-gray-500">
                Passwords and tokens are stored encrypted and never shown again.
                Reference one in a step as{' '}
                <code className="text-gray-300">{'{{NAME}}'}</code>, for example{' '}
                <code className="text-gray-300">{'"Authorization": "Bearer {{API_TOKEN}}"'}</code>.
              </p>

              {(() => {
                const pending = Object.keys(secretChanges).filter(
                  (key) => !secretNames.includes(key)
                );
                const rows = [...secretNames, ...pending];

                return rows.length > 0 && (
                  <ul className="mb-3 space-y-2">
                    {rows.map((secretName) => {
                      const change = secretChanges[secretName];
                      const removed = change === null;
                      const changed = typeof change === 'string';
                      return (
                        <li
                          key={secretName}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 bg-[#090a0b] px-3 py-2"
                        >
                          <div className="flex flex-wrap items-center gap-3">
                            <code className={`text-sm ${removed ? 'text-gray-500 line-through' : 'text-gray-200'}`}>
                              {secretName}
                            </code>
                            <span className="font-mono text-xs text-gray-500">••••••••</span>
                            {removed && <span className="text-xs text-red-300">Will be removed on save</span>}
                            {changed && (
                              <span className="text-xs text-amber-300">
                                {secretNames.includes(secretName) ? 'Will be replaced on save' : 'Will be added on save'}
                              </span>
                            )}
                          </div>
                          {removed || changed ? (
                            <button
                              type="button"
                              onClick={() => undoSecretChange(secretName)}
                              className="text-xs text-gray-300 hover:text-white"
                            >
                              Undo
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => markSecretRemoved(secretName)}
                              className="text-xs text-red-300 hover:text-red-200"
                            >
                              Remove
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                );
              })()}

              <div className="flex flex-wrap gap-2">
                <input
                  value={newSecret.name}
                  onChange={(event) => setNewSecret((current) => ({ ...current, name: event.target.value }))}
                  maxLength={64}
                  placeholder="NAME"
                  aria-label="Secret variable name"
                  className="w-40 rounded-lg border border-white/10 bg-[#090a0b] px-3 py-2 font-mono text-sm text-white outline-none focus:border-emerald-500"
                />
                <input
                  type="password"
                  value={newSecret.value}
                  onChange={(event) => setNewSecret((current) => ({ ...current, value: event.target.value }))}
                  autoComplete="new-password"
                  placeholder="Value (add, or replace an existing name)"
                  aria-label="Secret variable value"
                  className="min-w-[200px] flex-1 rounded-lg border border-white/10 bg-[#090a0b] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
                />
                <button
                  type="button"
                  onClick={queueSecret}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-2 text-sm text-gray-300 hover:bg-white/5"
                >
                  <Plus size={14} />
                  Add secret
                </button>
              </div>
            </div>

            <ScheduleSettings value={schedule} onChange={setSchedule} />

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
              <div className="flex gap-2">
                {!isNew && (
                  <WriteOnly>
                    <button
                      type="button"
                      onClick={deleteTest}
                      className="inline-flex items-center gap-2 rounded-lg border border-red-500/20 px-3 py-2 text-sm text-red-300 hover:bg-red-500/10"
                    >
                      <Trash2 size={15} />
                      Delete
                    </button>
                  </WriteOnly>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <WriteOnly>
                  <button
                    type="submit"
                    disabled={saving}
                    className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-4 py-2 text-sm font-medium hover:bg-white/10 disabled:opacity-50"
                  >
                    {saving
                      ? <LoaderCircle size={16} className="animate-spin" />
                      : <Save size={16} />}
                    {saving ? 'Saving…' : 'Save test'}
                  </button>
                </WriteOnly>
                <WriteOnly>
                  <button
                    type="button"
                    onClick={runTest}
                    disabled={running || isNew || !selectedId}
                    className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-black hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {running
                      ? <LoaderCircle size={16} className="animate-spin" />
                      : <Play size={16} />}
                    {running ? 'Running…' : 'Run test'}
                  </button>
                </WriteOnly>
              </div>
            </div>
            </fieldset>
          </form>

          {selectedRun && (
            <section className="space-y-4 rounded-xl border border-white/10 bg-[#111315] p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-semibold">Execution results</h2>
                  <p className="mt-1 text-xs text-gray-500">
                    Run #{selectedRun.id} · {formatDate(selectedRun.started_at)}
                  </p>
                </div>
                <StatusPill status={selectedRun.status} />
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <div className="rounded-lg border border-white/5 bg-white/[0.03] p-3">
                  <p className="text-xs text-gray-500">Total duration</p>
                  <p className="mt-1 text-lg font-semibold">
                    {duration(selectedRun.duration_ms)}
                  </p>
                </div>
                <div className="rounded-lg border border-white/5 bg-white/[0.03] p-3">
                  <p className="text-xs text-gray-500">Steps executed</p>
                  <p className="mt-1 text-lg font-semibold">
                    {Array.isArray(selectedRun.results) ? selectedRun.results.length : 0}
                  </p>
                </div>
                <div className="col-span-2 rounded-lg border border-white/5 bg-white/[0.03] p-3 sm:col-span-1">
                  <p className="text-xs text-gray-500">Finished</p>
                  <p className="mt-1 text-sm font-medium">
                    {formatDate(selectedRun.finished_at)}
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                {Array.isArray(selectedRun.results) && selectedRun.results.map((result, index) => (
                  <StepResult
                    key={`${selectedRun.id}-${index}`}
                    result={result}
                    index={index}
                  />
                ))}
              </div>
            </section>
          )}

          {selectedId && !isNew && (
            <TrendPanel
              testId={selectedId}
              request={request}
              refreshKey={runs[0]?.id ?? 0}
            />
          )}

          <section className="rounded-xl border border-white/10 bg-[#111315] p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <History size={18} className="text-emerald-400" />
                  <h2 className="text-lg font-semibold">Run history</h2>
                </div>
                <p className="mt-1 text-sm text-gray-400">
                  Select a previous execution to inspect its recorded results.
                </p>
              </div>
              {selectedId && !isNew && (
                <button
                  type="button"
                  onClick={() => loadRuns(selectedId)}
                  className="inline-flex items-center gap-2 rounded-md border border-white/10 px-3 py-2 text-xs text-gray-300 hover:bg-white/5"
                >
                  <RefreshCw size={14} />
                  Refresh history
                </button>
              )}
            </div>

            {!selectedId || isNew ? (
              <p className="py-6 text-center text-sm text-gray-500">
                Save a test to view its run history.
              </p>
            ) : runs.length === 0 ? (
              <div className="py-8 text-center">
                <Clock3 size={24} className="mx-auto mb-2 text-gray-500" />
                <p className="text-sm text-gray-300">No runs recorded yet</p>
                <p className="mt-1 text-xs text-gray-500">
                  Run this test to create its first execution record.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-left text-sm">
                  <thead className="border-b border-white/10 text-xs uppercase text-gray-500">
                    <tr>
                      <th className="px-3 py-3 font-medium">Result</th>
                      <th className="px-3 py-3 font-medium">Started</th>
                      <th className="px-3 py-3 font-medium">Duration</th>
                      <th className="px-3 py-3 font-medium">Summary</th>
                      <th className="px-3 py-3 font-medium">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {runs.map((run) => (
                      <tr key={run.id} className="text-gray-300">
                        <td className="px-3 py-3">
                          <StatusPill status={run.status} />
                          {run.trigger_type === 'schedule' && (
                            <span className="mt-1 block text-xs text-gray-500">Scheduled</span>
                          )}
                        </td>
                        <td className="px-3 py-3 text-xs text-gray-400">
                          {formatDate(run.started_at)}
                        </td>
                        <td className="px-3 py-3 text-xs">
                          {duration(run.duration_ms)}
                        </td>
                        <td className="max-w-[280px] px-3 py-3 text-xs text-gray-400">
                          {runSummary(run) || '—'}
                        </td>
                        <td className="px-3 py-3">
                          <button
                            type="button"
                            onClick={() => setSelectedRun(run)}
                            className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400 hover:text-emerald-300"
                          >
                            <Activity size={14} />
                            Inspect
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {nextCursor && (
                  <div className="pt-4 text-center">
                    <button
                      type="button"
                      onClick={loadMoreRuns}
                      disabled={loadingMore}
                      className="inline-flex items-center gap-2 rounded-md border border-white/10 px-3 py-2 text-xs text-gray-300 hover:bg-white/5 disabled:opacity-50"
                    >
                      {loadingMore && <LoaderCircle size={14} className="animate-spin" />}
                      {loadingMore ? 'Loading…' : 'Load older runs'}
                    </button>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
