import { Link } from 'react-router-dom'
import { signedIn } from '../utils/session'

const STEPS = [
  { to: '/hosts', title: 'Add a host', text: 'Create it and copy the API key. It is shown only once.' },
  { to: '/hosts', title: 'Start the agent', text: 'Put the key in agent/.env and run the agent on that machine.' },
  { to: '/uptime', title: 'Monitor a website', text: 'Check a URL or API, no agent needed.' },
  { to: '/settings', title: 'Choose where alerts go', text: 'Add an email or webhook channel.' },
]

// Shown on the dashboard until the account has its first host.
export default function GettingStarted() {
  const viewer = signedIn().role === 'viewer'

  return (
    <section aria-labelledby="getting-started" className="mb-6 rounded-xl border border-emerald-800 bg-[#101510] p-5">
      <h2 id="getting-started" className="text-lg font-semibold">
        {viewer ? 'Nothing to show yet' : 'Get started'}
      </h2>

      {viewer ? (
        <p className="mt-2 text-sm text-gray-400">
          No hosts have been added. Ask the account owner or an editor to add one.
        </p>
      ) : (
        <ol className="mt-3 grid gap-3 sm:grid-cols-2">
          {STEPS.map((step, index) => (
            <li key={step.title}>
              <Link to={step.to} className="block h-full rounded-lg border border-[#2a2a2a] bg-[#1a1a1a] p-3 hover:border-emerald-500">
                <span className="text-sm font-semibold text-emerald-400">{index + 1}. {step.title}</span>
                <span className="mt-1 block text-xs text-gray-400">{step.text}</span>
              </Link>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
