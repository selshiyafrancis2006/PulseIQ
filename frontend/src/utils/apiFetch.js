// Centralized fetch wrapper.
// - Sends the session cookie with every request.
// - On a 401 response, forgets the session and redirects to /login.
//
// Usage is identical to the native fetch():
//   const res = await apiFetch('http://localhost:5000/api/alerts')
import { SESSION_HEADERS, endSession, sessionMarker } from './session';

export async function apiFetch(url, options = {}) {
  const marker = sessionMarker();

  const res = await fetch(url, {
    ...options,
    credentials: 'include',
    headers: { ...(options.headers || {}), ...SESSION_HEADERS },
  });

  // Ignore a late reply to a request made before signing in again.
  if (res.status === 401 && marker && sessionMarker() === marker) {
    endSession();

    // Avoid redirect loop if we're already on the login page
    if (window.location.pathname !== '/login') {
      window.location.href = '/login';
    }
  }

  return res;
}
