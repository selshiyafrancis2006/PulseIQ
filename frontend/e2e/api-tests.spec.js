import { test, expect } from '@playwright/test';

const API = 'http://127.0.0.1:5051';

// Uses a loopback target, which the server refuses to call, so the run has a
// predictable result without any internet access.
test('create, schedule and run an API test', async ({ page, request }) => {
    const email = `e2e-api-${Date.now()}-${Math.random().toString(16).slice(2)}@test.dev`;

    const register = await request.post(`${API}/api/auth/register`, {
        data: { email, password: 'password123' }
    });
    const { token } = await register.json();

    await page.addInitScript((value) => localStorage.setItem('token', value), token);
    await page.goto('/api-tests');

    await page.getByRole('button', { name: 'New test' }).click();
    await page.getByPlaceholder('e.g. Public API availability').fill('e2e api test');
    await page.getByLabel('Step 1 URL').fill('http://127.0.0.1:9/health');
    await page.getByLabel('Run on a schedule').check();
    await page.getByRole('button', { name: 'Save test' }).click();

    await expect(page.getByText('1 steps · Scheduled')).toBeVisible();

    await page.getByRole('button', { name: 'Run test' }).click();

    await expect(page.getByText('Test failed at step 1.')).toBeVisible();
    await expect(page.getByText('Blocked address')).toBeVisible();
    await expect(page.getByText('Pass rate', { exact: true })).toBeVisible();
});
