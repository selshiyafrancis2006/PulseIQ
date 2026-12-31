import { KeyRound, Plus } from 'lucide-react';
import { FieldLabel } from './RunResult.jsx';

export default function SecretVariables({
  markSecretRemoved,
  newSecret,
  queueSecret,
  secretChanges,
  secretNames,
  setNewSecret,
  undoSecretChange,
}) {
  return (
    <>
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
    </>
  );
}
