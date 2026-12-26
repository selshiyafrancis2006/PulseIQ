const CARDS = [
  { key: "total", title: "Total Services", color: "text-white" },
  { key: "healthy", title: "Healthy", color: "text-emerald-400" },
  { key: "degraded", title: "Degraded", color: "text-yellow-400" },
  { key: "down", title: "Down", color: "text-red-400" },
  { key: "no_data", title: "No data", color: "text-gray-400" },
  { key: "maintenance", title: "Maintenance", color: "text-sky-400" },
];

export default function ServiceHealthSummary({ summary }) {
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-5">
      {CARDS.map((card) => (
        <div
          key={card.key}
          className="bg-[#161B22] border border-gray-800 rounded-xl p-5"
        >
          <p className="text-gray-400 text-sm">{card.title}</p>

          <p className={`text-3xl font-bold mt-4 ${card.color}`}>
            {summary[card.key]}
          </p>
        </div>
      ))}
    </div>
  );
}
