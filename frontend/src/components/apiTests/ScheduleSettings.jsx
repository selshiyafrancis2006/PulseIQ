const INPUT = 'rounded-lg border border-white/10 bg-[#090a0b] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500 disabled:opacity-50';

const INTERVALS = [
  [60, 'Every minute'],
  [300, 'Every 5 minutes'],
  [900, 'Every 15 minutes'],
  [1800, 'Every 30 minutes'],
  [3600, 'Every hour'],
  [21600, 'Every 6 hours'],
  [86400, 'Every day'],
];

export default function ScheduleSettings({ value, onChange }) {
  const set = (changes) => onChange({ ...value, ...changes });
  const off = !value.schedule_enabled;
  // An interval set through the API may not be one of the presets.
  const intervals = INTERVALS.some(([seconds]) => seconds === value.interval_seconds)
    ? INTERVALS
    : [...INTERVALS, [value.interval_seconds, `Every ${value.interval_seconds} seconds`]];

  return (
    <fieldset className="space-y-3 rounded-lg border border-white/10 p-4">
      <legend className="px-1 text-sm font-medium text-gray-300">Schedule and alerts</legend>

      <label className="flex items-center gap-2 text-sm text-gray-200">
        <input
          type="checkbox"
          checked={value.schedule_enabled}
          onChange={(event) => set({ schedule_enabled: event.target.checked })}
        />
        Run on a schedule
      </label>

      <div className="flex flex-wrap items-center gap-3 text-sm text-gray-300">
        <label className="flex items-center gap-2">
          Interval
          <select
            aria-label="Interval"
            value={value.interval_seconds}
            disabled={off}
            onChange={(event) => set({ interval_seconds: Number(event.target.value) })}
            className={INPUT}
          >
            {intervals.map(([seconds, label]) => (
              <option key={seconds} value={seconds}>{label}</option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2">
          Alert after
          <select
            aria-label="Alert after"
            value={value.failure_threshold}
            disabled={off || !value.notify_enabled}
            onChange={(event) => set({ failure_threshold: Number(event.target.value) })}
            className={INPUT}
          >
            {Array.from({ length: 10 }, (_, index) => index + 1).map((count) => (
              <option key={count} value={count}>
                {count === 1 ? '1 failure' : `${count} failures in a row`}
              </option>
            ))}
          </select>
        </label>
      </div>

      <label className="flex items-center gap-2 text-sm text-gray-200">
        <input
          type="checkbox"
          checked={value.notify_enabled}
          disabled={off}
          onChange={(event) => set({ notify_enabled: event.target.checked })}
        />
        Notify my channels on failure and recovery
      </label>

      <p className="text-xs text-gray-500">
        Only scheduled runs send alerts. Account-wide maintenance windows mute them.
      </p>
    </fieldset>
  );
}
