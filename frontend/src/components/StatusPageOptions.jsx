const inputClass =
  'mt-2 w-full rounded-lg border border-[#303030] bg-[#111] px-4 py-3 text-sm text-white outline-none focus:border-emerald-500';

export default function StatusPageOptions({ options, onChange, subscribers }) {
  const set = (field, value) => onChange({ ...options, [field]: value });

  const text = (field, label, props) => (
    <label className="block text-sm text-gray-300">
      {label}
      <input className={inputClass} value={options[field]} maxLength={500}
        onChange={(event) => set(field, event.target.value)} {...props} />
    </label>
  );

  const check = (field, label, hint) => (
    <label className="flex cursor-pointer items-start gap-3">
      <input type="checkbox" className="mt-1 accent-emerald-500" checked={options[field]}
        onChange={(event) => set(field, event.target.checked)} />
      <span>
        <span className="block text-sm text-white">{label}</span>
        <span className="mt-1 block text-xs text-gray-400">{hint}</span>
      </span>
    </label>
  );

  return (
    <section className="space-y-5 rounded-xl border border-[#292929] bg-[#141414] p-6">
      <h2 className="text-lg font-medium text-white">Branding and visitor features</h2>
      {text('logo_url', 'Logo address (https)', { type: 'url', placeholder: 'https://example.com/logo.png' })}
      {text('accent_color', 'Accent colour', { placeholder: '#10b981', pattern: '#[0-9a-fA-F]{6}', title: 'A colour like #10b981' })}
      {text('support_url', 'Support link', { placeholder: 'https://example.com/help or mailto:help@example.com' })}
      {check('show_response_times', 'Show response time charts', 'Hourly averages for the last 7 days, for each service.')}
      {check('allow_subscribers', 'Allow email subscriptions',
        subscribers.available
          ? `Visitors get new incidents and updates by email. Confirmed subscribers: ${subscribers.count}.`
          : 'The subscribe form stays hidden until the server has SMTP_HOST, SMTP_FROM and APP_URL set.')}
    </section>
  );
}
