export default function AlertPagination({ page, pageSize, total, onPage, disabled }) {
  if (total <= pageSize) return null

  const first = page * pageSize + 1
  const last = Math.min(total, (page + 1) * pageSize)
  const lastPage = Math.ceil(total / pageSize) - 1

  const button = 'px-4 py-2 rounded-lg text-sm bg-[#151515] text-gray-200 disabled:opacity-40'

  return (
    <nav aria-label="Alert pages" className="mt-6 flex items-center justify-between">
      <p className="text-sm text-gray-400">
        Showing {first}–{last} of {total}
      </p>
      <div className="flex gap-2">
        <button
          type="button"
          className={button}
          disabled={disabled || page === 0}
          onClick={() => onPage(page - 1)}
        >
          Previous
        </button>
        <button
          type="button"
          className={button}
          disabled={disabled || page >= lastPage}
          onClick={() => onPage(page + 1)}
        >
          Next
        </button>
      </div>
    </nav>
  )
}
