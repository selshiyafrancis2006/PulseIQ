import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { CHECK_TYPES, METHODS, draftsFromText, fromDraft, toDraft } from '../../utils/apiTestSteps';

const INPUT = 'rounded-lg border border-white/10 bg-[#090a0b] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500';
const SMALL_BUTTON = 'inline-flex items-center gap-1.5 rounded-md border border-white/10 px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/5';

const replaceAt = (list, index, item) => list.map((old, i) => (i === index ? item : old));
const removeAt = (list, index) => list.filter((_, i) => i !== index);

function RemoveButton({ label, onClick }) {
  return (
    <button type="button" aria-label={label} onClick={onClick} className="p-2 text-red-300 hover:text-red-200">
      <Trash2 size={14} />
    </button>
  );
}

function PairRows({ title, rows, keyLabel, valueLabel, addLabel, onChange }) {
  return (
    <div className="space-y-2">
      <p className="text-xs font-medium text-gray-400">{title}</p>
      {rows.map((row, index) => (
        <div key={index} className="flex flex-wrap gap-2">
          <input
            aria-label={`${title} ${index + 1} ${keyLabel}`}
            placeholder={keyLabel}
            value={row.key}
            onChange={(event) => onChange(replaceAt(rows, index, { ...row, key: event.target.value }))}
            className={`${INPUT} w-48`}
          />
          <input
            aria-label={`${title} ${index + 1} ${valueLabel}`}
            placeholder={valueLabel}
            value={row.value}
            onChange={(event) => onChange(replaceAt(rows, index, { ...row, value: event.target.value }))}
            className={`${INPUT} min-w-[160px] flex-1`}
          />
          <RemoveButton label={`Remove ${title} ${index + 1}`} onClick={() => onChange(removeAt(rows, index))} />
        </div>
      ))}
      <button type="button" className={SMALL_BUTTON} onClick={() => onChange([...rows, { key: '', value: '' }])}>
        <Plus size={13} />
        {addLabel}
      </button>
    </div>
  );
}

function CheckRows({ checks, onChange }) {
  return (
    <div className="space-y-2">
      <p className="text-xs font-medium text-gray-400">
        Checks (without a status check, only 2xx passes)
      </p>
      {checks.map((check, index) => {
        const info = CHECK_TYPES.find((item) => item.type === check.type);
        const update = (changes) => onChange(replaceAt(checks, index, { ...check, ...changes }));

        return (
          <div key={index} className="flex flex-wrap gap-2">
            <select
              aria-label={`Check ${index + 1} type`}
              value={check.type}
              onChange={(event) => {
                const next = CHECK_TYPES.find((item) => item.type === event.target.value);
                update({ type: next.type, target: '', value: next.value === 'boolean' ? 'true' : '' });
              }}
              className={INPUT}
            >
              {CHECK_TYPES.map((item) => (
                <option key={item.type} value={item.type}>{item.label}</option>
              ))}
            </select>
            {info.target && (
              <input
                aria-label={`Check ${index + 1} target`}
                placeholder={info.target}
                value={check.target}
                onChange={(event) => update({ target: event.target.value })}
                className={`${INPUT} w-48`}
              />
            )}
            {info.value === 'boolean' ? (
              <select
                aria-label={`Check ${index + 1} value`}
                value={check.value}
                onChange={(event) => update({ value: event.target.value })}
                className={INPUT}
              >
                <option value="true">Yes</option>
                <option value="false">No</option>
              </select>
            ) : (
              <input
                aria-label={`Check ${index + 1} value`}
                placeholder={info.value === 'range' ? '200-299' : 'Expected'}
                value={check.value}
                onChange={(event) => update({ value: event.target.value })}
                className={`${INPUT} min-w-[140px] flex-1`}
              />
            )}
            <RemoveButton label={`Remove check ${index + 1}`} onClick={() => onChange(removeAt(checks, index))} />
          </div>
        );
      })}
      <button
        type="button"
        className={SMALL_BUTTON}
        onClick={() => onChange([...checks, { type: 'status', target: '', value: '200' }])}
      >
        <Plus size={13} />
        Add check
      </button>
    </div>
  );
}

function StepCard({ draft, number, canRemove, onChange, onRemove }) {
  const update = (changes) => onChange({ ...draft, ...changes });

  return (
    <fieldset className="space-y-4 rounded-lg border border-white/10 p-4">
      <legend className="px-1 text-sm font-semibold">Step {number}</legend>

      <div className="flex flex-wrap gap-2">
        <input
          aria-label={`Step ${number} name`}
          placeholder="Step name (optional)"
          value={draft.name}
          maxLength={100}
          onChange={(event) => update({ name: event.target.value })}
          className={`${INPUT} min-w-[180px] flex-1`}
        />
        <input
          aria-label={`Step ${number} timeout in milliseconds`}
          placeholder="Timeout ms (10000)"
          value={draft.timeout}
          onChange={(event) => update({ timeout: event.target.value })}
          className={`${INPUT} w-44`}
        />
        {canRemove && <RemoveButton label={`Remove step ${number}`} onClick={onRemove} />}
      </div>

      <div className="flex flex-wrap gap-2">
        <select
          aria-label={`Step ${number} method`}
          value={draft.method}
          onChange={(event) => update({ method: event.target.value })}
          className={INPUT}
        >
          {METHODS.map((method) => <option key={method}>{method}</option>)}
        </select>
        <input
          aria-label={`Step ${number} URL`}
          placeholder="https://example.com/path"
          value={draft.url}
          onChange={(event) => update({ url: event.target.value })}
          className={`${INPUT} min-w-[220px] flex-1`}
        />
      </div>

      <PairRows
        title="Header"
        rows={draft.headers}
        keyLabel="name"
        valueLabel="value"
        addLabel="Add header"
        onChange={(headers) => update({ headers })}
      />

      <div className="space-y-2">
        <label className="flex items-center gap-2 text-xs font-medium text-gray-400">
          Body
          <select
            aria-label={`Step ${number} body type`}
            value={draft.bodyMode}
            onChange={(event) => update({ bodyMode: event.target.value })}
            className={INPUT}
          >
            <option value="none">None</option>
            <option value="json">JSON</option>
            <option value="text">Text</option>
          </select>
        </label>
        {draft.bodyMode !== 'none' && (
          <textarea
            aria-label={`Step ${number} body`}
            rows={4}
            spellCheck={false}
            value={draft.bodyText}
            onChange={(event) => update({ bodyText: event.target.value })}
            className={`${INPUT} w-full font-mono`}
          />
        )}
      </div>

      <CheckRows checks={draft.checks} onChange={(checks) => update({ checks })} />

      <PairRows
        title="Extract"
        rows={draft.extract}
        keyLabel="variable"
        valueLabel="field path"
        addLabel="Add extraction"
        onChange={(extract) => update({ extract })}
      />
    </fieldset>
  );
}

// The JSON text stays the source of truth. The form keeps its own draft so
// half-typed rows are not lost, and the parent remounts it (with `key`) when
// a different test is loaded.
export default function StepEditor({ text, onChange }) {
  const [drafts, setDrafts] = useState(() => draftsFromText(text));

  if (!drafts) {
    return (
      <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
        The form cannot show these steps. Switch to JSON to fix or finish them.
      </p>
    );
  }

  function commit(next) {
    setDrafts(next);
    try {
      onChange(JSON.stringify(next.map(fromDraft), null, 2), '');
    } catch (error) {
      // Keep the last good JSON, but tell the page not to save it.
      onChange(null, error.message);
    }
  }

  return (
    <div className="space-y-4">
      {drafts.map((draft, index) => (
        <StepCard
          key={index}
          draft={draft}
          number={index + 1}
          canRemove={drafts.length > 1}
          onChange={(next) => commit(replaceAt(drafts, index, next))}
          onRemove={() => commit(removeAt(drafts, index))}
        />
      ))}
      <button
        type="button"
        disabled={drafts.length >= 10}
        className={`${SMALL_BUTTON} disabled:opacity-40`}
        onClick={() => commit([
          ...drafts,
          toDraft({ method: 'GET', url: 'https://example.com', assertions: { status: 200 } }),
        ])}
      >
        <Plus size={13} />
        Add step
      </button>
    </div>
  );
}
