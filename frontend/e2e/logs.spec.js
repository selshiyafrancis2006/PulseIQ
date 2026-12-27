import { test, expect } from '@playwright/test';

const API = 'http://127.0.0.1:5051';

test('logs arrive live, can be filtered and exported', async ({ page, request }) => {
    const email = `e2e-logs-${Date.now()}@test.dev`;
    const register = await request.post(`${API}/api/auth/register`, {
        data: { email, password: 'password123' }
    });
    const { token } = await register.json();
    const host = await request.post(`${API}/api/hosts/register`, {
        headers: { Authorization: `Bearer ${token}` },
        data: { name: `e2e-logs-${Date.now()}` }
    });
    const hostBody = await host.json();
    const apiKey = hostBody.api_key;

    expect(apiKey).toBeTruthy();

    const send = (logs) => request.post(`${API}/api/agent/logs`, {
        headers: { 'X-API-Key': apiKey },
        data: { logs }
    });

    await page.addInitScript((value) => localStorage.setItem('token', value), token);
    await page.goto('/logs');
    await expect(page.getByText('Live tail connected')).toBeVisible();

    const sent = await send([
        { message: 'checkout failed for order 1', level: 'ERROR', attributes: { order_id: 1 } },
        { message: 'checkout started', level: 'INFO' }
    ]);

    expect(sent.ok()).toBeTruthy();

    // Well inside the 30 s fallback poll, so this came through the socket.
    const failed = page.getByRole('button', { name: /checkout failed/ });
    const started = page.getByRole('button', { name: /checkout started/ });

    await expect(failed).toBeVisible({ timeout: 5000 });

    await page.getByLabel('Search logs').fill('@order_id:1');
    await expect(started).toBeHidden();
    await expect(failed).toBeVisible();
    await expect(page).toHaveURL(/q=/);

    const download = page.waitForEvent('download');

    await page.getByRole('button', { name: 'Export CSV' }).click();
    expect((await download).suggestedFilename()).toBe('pulseiq-logs.csv');
});
