// Pages are cursor based: new alerts do not shift them, so a page has a number
// but no fixed "21–40" range.
export default function AlertPagination({ page, hasNext, total, onPrevious, onNext, disabled }) {
  if (page === 0 && !hasNext) return null

  const button = 'px-4 py-2 rounded-lg text-sm bg-[#151515] text-gray-200 disabled:opacity-40'

  return (
    <nav aria-label="Alert pages" className="mt-6 flex items-center justify-between">
      <p className="text-sm text-gray-400">
        Page {page + 1} · {total} matching alerts
      </p>
      <div className="flex gap-2">
        <button
          type="button"
          className={button}
          disabled={disabled || page === 0}
          onClick={onPrevious}
        >
          Previous
        </button>
        <button
          type="button"
          className={button}
          disabled={disabled || !hasNext}
          onClick={onNext}
        >
          Next
        </button>
      </div>
    </nav>
  )
}
