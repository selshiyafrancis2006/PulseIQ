import { endSession } from '../utils/session';
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { API_BASE_URL } from '../config/api'

async function post(path, body) {
  const res = await fetch(`${API_BASE_URL}/api/auth/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || 'Something went wrong')
  return data.message
}

const readToken = () => new URLSearchParams(window.location.hash.slice(1)).get('token')

export default function PasswordReset({ mode }) {
  const resetting = mode === 'reset'
  const [token] = useState(readToken)
  const [value, setValue] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(false)

  const submit = async (event) => {
    event.preventDefault()
    setError('')
    setLoading(true)
    try {
      setMessage(resetting
        ? await post('reset-password', { token, password: value })
        : await post('forgot-password', { email: value }))
      // Any session in this browser ended with the old password.
      if (resetting) endSession()
    } catch (err) {
      setError(err instanceof TypeError ? 'Cannot connect to server' : err.message)
    }
    setLoading(false)
  }

  return (
    <div className="min-h-screen bg-[#050508] flex items-center justify-center px-4">
      <div className="w-full max-w-md bg-[#0f0f0f] border border-[#1a1a1a] rounded-2xl p-10">
        <h3 className="text-2xl font-bold text-white mb-6 text-center">
          {resetting ? 'Choose a new password' : 'Forgot your password?'}
        </h3>

        {error && <p role="alert" className="text-red-400 text-sm mb-4">{error}</p>}

        {message ? (
          <p role="status" className="text-emerald-400 text-sm mb-4">{message}</p>
        ) : resetting && !token ? (
          <p className="text-gray-400 text-sm mb-4">This reset link is incomplete. Ask for a new one.</p>
        ) : (
          <form onSubmit={submit}>
            <label htmlFor="reset-value" className="text-sm text-gray-400 mb-2 block">
              {resetting ? 'New password' : 'Email'}
            </label>
            <input
              id="reset-value"
              type={resetting ? 'password' : 'email'}
              autoComplete={resetting ? 'new-password' : 'email'}
              minLength={resetting ? 8 : undefined}
              required
              value={value}
              onChange={(e) => setValue(e.target.value)}
              className="w-full bg-[#1a1a1a] border border-[#2a2a2a] rounded-xl px-4 py-3 mb-6 text-white focus:outline-none focus:border-emerald-400"
            />
            <button
              type="submit"
              disabled={loading}
              className="w-full bg-emerald-400 text-black disabled:opacity-40 py-3 rounded-xl font-bold"
            >
              {loading ? 'Please wait...' : resetting ? 'Change password' : 'Send reset link'}
            </button>
          </form>
        )}

        <p className="text-center mt-6">
          <Link to="/login" className="text-sm text-gray-400 hover:text-white">Back to sign in</Link>
        </p>
      </div>
    </div>
  )
}
