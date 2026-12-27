export default function SettingsBlock({ title, description, children }) {
  return (
    <section className="space-y-4">
      <div className="border-b border-gray-800 pb-2">
        <h2 className="text-lg font-semibold text-white">{title}</h2>
        <p className="mt-1 text-sm text-gray-400">{description}</p>
      </div>

      <div className="rounded-xl border border-[#2a2a2a] bg-[#1a1a1a] p-5">
        {children}
      </div>
    </section>
  );
}
