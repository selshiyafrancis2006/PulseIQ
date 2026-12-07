export default function AlertSummary({ counts = {} }) {
  const items = [
    { label: 'Total Alerts', value: counts.total ?? 0 },
    { label: 'Active Alerts', value: counts.active ?? 0 },
    { label: 'Resolved Alerts', value: counts.resolved ?? 0 },
    { label: 'Critical', value: counts.critical ?? 0 },
    { label: 'Warnings', value: counts.warning ?? 0 },
    { label: 'Info', value: counts.info ?? 0 },
  ];

  return (
    <div className="mb-6">
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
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
      <p className="mt-2 text-xs text-gray-500">
        Total = Active + Resolved, and also Critical + Warnings + Info. The status and
        severity filters do not change these numbers.
      </p>
    </div>
  );
}
