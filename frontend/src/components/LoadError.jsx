export default function LoadError({ message, onRetry }) {
  return (
    <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">
      <p>{message}</p>
      {onRetry && (
        <button type="button" onClick={onRetry} className="mt-2 font-semibold underline hover:text-white">
          Try again
        </button>
      )}
    </div>
  )
}
