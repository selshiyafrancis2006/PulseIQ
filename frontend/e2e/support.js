import { expect } from '@playwright/test';

export const API = 'http://127.0.0.1:5051';

export const unique = () => `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

// Puts an existing token in the browser the way signing in does: the httpOnly
// cookie, plus the marker the app uses to know someone is signed in.
export async function signInWithToken(page, token) {
  await page.context().addCookies([{
    name: 'pulseiq_session', value: token, url: API, httpOnly: true, sameSite: 'Strict'
  }]);
  await page.addInitScript(() => localStorage.setItem(
    'pulseiq_session', JSON.stringify({ email: null, role: 'owner' })));
}

export const sessionToken = async (page) =>
  (await page.context().cookies(API)).find((cookie) => cookie.name === 'pulseiq_session')?.value;

// A new account, signed in.
export async function newAccount(page, request) {
  const response = await request.post(`${API}/api/auth/register`, {
    data: { email: `e2e-${unique()}@test.dev`, password: 'password123' }
  });
  expect(response.ok()).toBeTruthy();
  const { token } = await response.json();
  await signInWithToken(page, token);
  return { token, headers: { Authorization: `Bearer ${token}` } };
}
