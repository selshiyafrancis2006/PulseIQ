export default function AlertSummary({ counts = {} }) {
  const summary = {
    total: counts.total ?? 0,
    active: counts.active ?? 0,
    warning: counts.warning ?? 0,
    critical: counts.critical ?? 0,
  };

  const items = [
    { label: 'Total Alerts', value: summary.total },
    { label: 'Active Alerts', value: summary.active },
    { label: 'Warnings', value: summary.warning },
    { label: 'Critical', value: summary.critical },
  ];

  return (
    <div className="grid grid-cols-4 gap-4 mb-6">
      {items.map((item) => (
        <div
          key={item.label}
          className="bg-[#0f0f0f] border border-[#2a2a2a] rounded-xl p-4"
        >
          <p className="text-gray-500 text-sm">{item.label}</p>
          <h2 className="text-2xl font-bold">{item.value}</h2>
        </div>
      ))}
    </div>
  );
}