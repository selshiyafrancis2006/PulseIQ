import { test, expect } from '@playwright/test';

const API = 'http://127.0.0.1:5051';

test('user can mute one host, end the window, and set up a weekly one', async ({ page, request }) => {
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const hostName = `e2e-mw-host-${suffix}`;

    const register = await request.post(`${API}/api/auth/register`, {
        data: { email: `e2e-mw-${suffix}@test.dev`, password: 'password123' }
    });
    expect(register.ok()).toBeTruthy();
    const { token } = await register.json();

    const host = await request.post(`${API}/api/hosts/register`, {
        headers: { Authorization: `Bearer ${token}` },
        data: { name: hostName }
    });
    expect(host.ok()).toBeTruthy();

    await page.addInitScript(
        (value) => localStorage.setItem('token', value),
        token
    );
    page.on('dialog', (dialog) => dialog.accept());
    await page.goto('/maintenance');

    // One-off window for a single host.
    await page.getByLabel('Applies to').selectOption({ label: hostName });
    await expect(page.getByText("Mutes only this server's alerts")).toBeVisible();
    await page.getByLabel('Reason (optional)').fill('Kernel patch');
    await page.getByRole('button', { name: 'Create window' }).click();

    const active = page.getByRole('listitem').filter({ hasText: 'Kernel patch' });
    await expect(active.getByText(`Host: ${hostName}`)).toBeVisible();

    await active.getByRole('button', { name: 'End now' }).click();
    await page.getByRole('tab', { name: 'Ended (1)' }).click();
    await expect(active.getByText('Ended early by')).toBeVisible();

    // Weekly window, then stop it.
    await page.getByLabel('Reason (optional)').fill('Weekly backup');
    await page.getByLabel('Repeats weekly').check();
    await page.getByLabel('Time zone').selectOption('UTC');
    await page.getByRole('button', { name: 'Create window' }).click();

    await expect(page.getByRole('heading', { name: 'Recurring windows' })).toBeVisible();
    await expect(page.getByText('Sun at 02:00 (UTC) for 60 min')).toBeVisible();

    await page.getByRole('button', { name: 'Stop repeating' }).click();
    await expect(page.getByRole('heading', { name: 'Recurring windows' })).toBeHidden();
    await expect(page.getByRole('tab', { name: 'Upcoming (0)' })).toBeVisible();
});
