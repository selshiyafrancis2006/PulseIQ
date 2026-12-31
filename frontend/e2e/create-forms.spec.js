// Creates a real item through each main form and checks that the server kept
// it. A form that posts to the wrong address fails here, even when the backend
// and frontend tests each pass on their own.
import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { API, newAccount, sessionToken, unique } from './support.js';

const { codeAt } = createRequire(import.meta.url)('../../backend/src/utils/totp.js');
const oneTimeCode = (secret) => codeAt(secret, Math.floor(Date.now() / 30000));

let account;

test.beforeEach(async ({ page, request }) => {
  account = await newAccount(page, request);
});

const list = async (request, path) => {
  const response = await request.get(`${API}/api${path}`, { headers: account.headers });
  expect(response.ok(), `GET ${path} answered ${response.status()}`).toBeTruthy();
  return JSON.stringify(await response.json());
};

const addHost = async (request) => {
  const name = `host-${unique()}`;
  const response = await request.post(`${API}/api/hosts/register`, {
    headers: account.headers, data: { name }
  });
  expect(response.ok()).toBeTruthy();
  return name;
};

// Waits for the form's own request, so a 404 is reported as one.
async function submit(page, button, path) {
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === path),
    button.click()
  ]);
  expect(response.status(), `POST ${path}`).toBeLessThan(300);
}

test('watch process rule', async ({ page, request }) => {
  await page.goto('/alerts');
  await page.getByRole('button', { name: '+ Watch Process' }).click();
  await page.getByLabel('Process name').fill('e2e-nginx');
  await page.locator('form').getByLabel(/threshold/i).fill('75');
  await submit(page, page.locator('form button[type="submit"]'), '/api/process-rules');
  expect(await list(request, '/process-rules')).toContain('e2e-nginx');
});

test('APM alert rule', async ({ page, request }) => {
  await page.goto('/alerts');
  await page.getByRole('button', { name: '+ Create APM Rule' }).click();
  const form = page.getByRole('form', { name: 'New APM alert rule' });
  await form.getByPlaceholder('/api/orders').fill('/api/e2e-route');
  await form.locator('input[type="number"]').first().fill('800');
  await submit(page, form.locator('button[type="submit"]'), '/api/alert-rules');
  expect(await list(request, '/alert-rules')).toContain('/api/e2e-route');
});

test('uptime monitor', async ({ page, request }) => {
  await page.goto('/uptime');
  await page.getByRole('button', { name: '+ Add Monitor' }).click();
  await page.getByLabel('Name', { exact: true }).fill('e2e website');
  await page.getByLabel('URL', { exact: true }).fill('https://example.com');
  await submit(page, page.locator('form button[type="submit"]'), '/api/monitors');
  expect(await list(request, '/monitors')).toContain('e2e website');
});

test('heartbeat monitor', async ({ page, request }) => {
  await page.goto('/uptime');
  await page.getByRole('button', { name: '+ Add Monitor' }).click();
  await page.getByLabel('Name', { exact: true }).fill('e2e nightly job');
  await page.getByLabel('Monitor type').selectOption('HEARTBEAT');
  await submit(page, page.locator('form button[type="submit"]'), '/api/monitors');
  expect(await list(request, '/monitors')).toContain('e2e nightly job');
});

test('notification channel', async ({ page, request }) => {
  await page.goto('/settings');
  await page.getByRole('button', { name: '+ Add Channel' }).click();
  const form = page.locator('form').filter({ has: page.getByRole('button', { name: 'Save Channel' }) });
  // A public IP address needs no DNS, so the test works without internet.
  await form.locator('select').selectOption('webhook');
  await form.locator('input').nth(0).fill('e2e channel');
  await form.locator('input').nth(1).fill('https://93.184.216.34/hook');
  await submit(page, form.getByRole('button', { name: 'Save Channel' }), '/api/notification-channels');
  expect(await list(request, '/notification-channels')).toContain('e2e channel');
});

test('team member', async ({ page, request }) => {
  const email = `e2e-member-${unique()}@test.dev`;
  await page.goto('/settings');
  await page.getByLabel('Member email').fill(email);
  await page.getByLabel('Temporary password').fill('password123');
  const form = page.locator('form').filter({ has: page.getByRole('button', { name: 'Add member' }) });
  await form.getByLabel('Your password').fill('password123');
  await submit(page, form.getByRole('button', { name: 'Add member' }), '/api/account/team');
  expect(await list(request, '/account/team')).toContain(email);
});

test('dashboard and widget', async ({ page, request }) => {
  await addHost(request);
  await page.goto('/dashboards');
  await page.getByRole('button', { name: '+ New Dashboard' }).click();
  await page.getByPlaceholder('e.g. Prod Overview').fill('e2e dashboard');
  await submit(page, page.locator('form button[type="submit"]'), '/api/dashboards');
  expect(await list(request, '/dashboards')).toContain('e2e dashboard');

  if (!/\/dashboards\/\d+/.test(page.url())) await page.getByText('e2e dashboard').click();
  await page.getByRole('button', { name: 'Edit Dashboard' }).click();
  await page.getByRole('button', { name: '+ Add Widget' }).click();
  // The layout saves itself shortly after a change.
  const [saved] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().endsWith('/layout')),
    page.locator('form button[type="submit"]').click()
  ]);
  expect(saved.ok()).toBeTruthy();

  await page.reload();
  await expect(page.getByText(/^CPU Usage ·/)).toBeVisible();
});

test('log alert rule', async ({ page, request }) => {
  await page.goto('/logs');
  await page.getByRole('button', { name: /^(Alerts|Create alert)$/ }).first().click();
  await page.getByLabel('Name').fill('e2e log alert');
  await page.getByLabel('More than').fill('5');
  await page.getByLabel('In minutes').fill('10');
  await submit(page, page.getByRole('button', { name: 'Create alert' }).last(), '/api/logs/alerts');
  expect(await list(request, '/logs/alerts')).toContain('e2e log alert');
});

test('two-factor sign-in', async ({ page, request }) => {
  await page.goto('/settings');
  const section = page.locator('form').filter({ has: page.getByRole('button', { name: 'Set up two-factor' }) });
  await section.getByLabel('Your password').fill('password123');
  await section.getByRole('button', { name: 'Set up two-factor' }).click();

  const secret = await page.getByTestId('two-factor-secret').innerText();
  await page.getByLabel('Authentication code').fill(oneTimeCode(secret));
  await page.getByRole('button', { name: 'Turn on' }).click();
  await expect(page.getByRole('list', { name: 'Recovery codes' })).toBeVisible();

  const profile = await request.get(`${API}/api/account/2fa`, {
    headers: { Authorization: `Bearer ${await sessionToken(page)}` }
  });
  expect((await profile.json()).enabled).toBe(true);

  // The page itself never holds the token.
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('eyJ');
});
