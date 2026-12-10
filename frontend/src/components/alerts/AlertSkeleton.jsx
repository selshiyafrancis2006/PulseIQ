// Placeholder cards shown while the first page loads.
export default function AlertSkeleton({ cards = 3 }) {
  return (
    <div>
      <p role="status" className="sr-only">Loading alerts...</p>
      <div aria-hidden="true" className="space-y-4">
        {Array.from({ length: cards }, (_, index) => (
          <div
            key={index}
            data-testid="alert-skeleton"
            className="animate-pulse rounded-xl border border-[#2a2a2a] bg-[#0f0f0f] p-5"
          >
            <div className="h-5 w-48 rounded bg-[#1f1f1f]" />
            <div className="mt-3 h-4 w-32 rounded bg-[#1f1f1f]" />
            <div className="mt-4 grid grid-cols-3 gap-4">
              <div className="h-14 rounded-lg bg-[#151515]" />
              <div className="h-14 rounded-lg bg-[#151515]" />
              <div className="h-14 rounded-lg bg-[#151515]" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
