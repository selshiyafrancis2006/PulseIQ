import { Link } from 'react-router-dom'

export default function NotFound() {
  return (
    <main className="h-screen overflow-y-auto flex flex-col items-center justify-center gap-4 bg-[#0f0f0f] p-6 text-center text-white">
      <h1 className="text-3xl font-bold">Page not found</h1>
      <p className="text-gray-400">The address may be mistyped, or the page has moved.</p>
      <Link to="/" className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold hover:bg-emerald-500">
        Go to the home page
      </Link>
    </main>
  )
}
