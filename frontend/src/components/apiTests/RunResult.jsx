import { AlertTriangle, CheckCircle2, XCircle } from 'lucide-react'
import { duration, stepDuration, FAILURE_TITLES, assertionText } from './apiTestFormat'

function FieldLabel({ children }) {
  return (
    <label className="mb-2 block text-sm font-medium text-gray-300">
      {children}
    </label>
  );
}

function StatusPill({ status }) {
  const passed = status === 'passed';
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${
      passed
        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
        : 'border-red-500/30 bg-red-500/10 text-red-400'
    }`}>
      {passed ? <CheckCircle2 size={13} /> : <XCircle size={13} />}
      {passed ? 'Passed' : 'Failed'}
    </span>
  );
}

function StepResult({ result, index }) {
  const assertions = Array.isArray(result.assertions) ? result.assertions : [];

  return (
    <div className="rounded-lg border border-white/10 bg-[#090a0b] p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {result.passed
            ? <CheckCircle2 size={17} className="text-emerald-400" />
            : <XCircle size={17} className="text-red-400" />}
          <span className="text-sm font-semibold">
            Step {result.step ?? index + 1}
          </span>
          {result.name && (
            <span className="text-sm text-gray-400">{result.name}</span>
          )}
          {result.method && (
            <span className="rounded bg-white/5 px-2 py-1 font-mono text-xs text-gray-300">
              {result.method}
            </span>
          )}
          {result.statusCode != null && (
            <span className="rounded bg-white/5 px-2 py-1 font-mono text-xs text-gray-300">
              HTTP {result.statusCode}
            </span>
          )}
        </div>
        <div className="flex flex-wrap gap-3 text-xs text-gray-500">
          {result.responseTimeMs != null && (
            <span>Response {duration(result.responseTimeMs)}</span>
          )}
          <span>Step {duration(stepDuration(result))}</span>
        </div>
      </div>

      {result.url && (
        <p className="mb-3 break-all font-mono text-xs text-gray-400">
          {result.url}
        </p>
      )}

      {result.error && (
        <div className="mb-3 flex items-start gap-2 rounded-md border border-red-500/20 bg-red-500/10 px-3 py-2 text-sm text-red-300">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" />
          <div>
            <p className="font-medium">
              {FAILURE_TITLES[result.errorType] ?? 'Step failed'}
            </p>
            <p className="text-red-300/80">{result.error}</p>
          </div>
        </div>
      )}

      {assertions.length > 0 && (
        <ul className="space-y-1.5">
          {assertions.map((assertion, assertionIndex) => (
            <li
              key={`${assertion.type}-${assertionIndex}`}
              className={`flex items-center gap-2 text-xs ${
                assertion.passed ? 'text-gray-300' : 'text-red-300'
              }`}
            >
              {assertion.passed
                ? <CheckCircle2 size={14} className="shrink-0 text-emerald-400" />
                : <XCircle size={14} className="shrink-0 text-red-400" />}
              <span>{assertionText(assertion)}</span>
              {assertion.implicit && (
                <span className="text-gray-500">(default check)</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export { FieldLabel, StatusPill, StepResult }
