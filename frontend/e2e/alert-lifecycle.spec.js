import { test, expect } from '@playwright/test';

const API = 'http://127.0.0.1:5051';

test('alert lifecycle: create, breach, recover, and history', async ({ page, request }) => {
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const email = `e2e-alert-${suffix}@test.dev`;
    const hostName = `e2e-alert-host-${suffix}`;

    await page.goto('/login');
    await page.getByRole('button', { name: 'Sign Up' }).click();

    await expect(page.getByRole('heading', { name: 'Create account' })).toBeVisible();

    await page.locator('input[type="email"]').fill(email);
    await page.locator('input[type="password"]').fill('password123');
    await page.getByRole('button', { name: /Create Account/ }).click();

    await expect(page).toHaveURL(/\/dashboard$/);

    const token = await page.evaluate(() => localStorage.getItem('token'));
    expect(token).toBeTruthy();

    const hostResponse = await request.post(`${API}/api/hosts/register`, {
        headers: { Authorization: `Bearer ${token}` },
        data: { name: hostName }
    });

    expect(hostResponse.ok()).toBeTruthy();

    const hostData = await hostResponse.json();
    const apiKey = hostData.api_key;
    expect(apiKey).toBeTruthy();

    await page.getByRole('link', { name: 'Alert Thresholds' }).click();
    await expect(page.getByRole('heading', { name: 'Alert Thresholds' })).toBeVisible();

    await page.getByRole('button', { name: '+ Create Rule' }).click();

    const form = page.locator('form');

    await form.locator('select').nth(0).selectOption('cpu_usage');
    await form.locator('select').nth(1).selectOption('>');
    await form.getByLabel(/^Threshold/).fill('80');
    await form.getByLabel('Recovery threshold (optional)').fill('60');

    await form.getByRole('button', { name: 'Create Rule' }).click();

    await expect(page.getByText('Create Alert Rule')).toHaveCount(0);

    let timestamp = Date.now();

    async function sendMetric(cpuUsage) {
        timestamp = Math.max(Date.now(), timestamp + 1000);

        const response = await request.post(`${API}/api/agent/metrics`, {
            headers: { 'x-api-key': apiKey },
            data: {
                cpu_usage: cpuUsage,
                memory_usage: 30,
                disk_usage: 20,
                network_in: 10,
                network_out: 5,
                sample_id: crypto.randomUUID(),
                collected_at: new Date(timestamp).toISOString()
            }
        });

        expect(response.ok()).toBeTruthy();
    }

    async function getCpuAlert() {
        const response = await request.get(`${API}/api/alerts/history`, {
            headers: { Authorization: `Bearer ${token}` }
        });

        expect(response.ok()).toBeTruthy();

        const body = await response.json();

        return body.alerts?.find(alert => alert.metric_name === 'cpu_usage') ?? null;
    }

    await sendMetric(90);

    await expect.poll(
        async () => (await getCpuAlert())?.status ?? null,
        { timeout: 15000 }
    ).toBe('active');

    await sendMetric(50);

    await expect.poll(
        async () => (await getCpuAlert())?.resolved_at ?? null,
        { timeout: 15000 }
    ).not.toBeNull();

    await page.getByRole('link', { name: 'Alert History' }).click();

    await expect(page.getByRole('heading', { name: 'Alert History' })).toBeVisible();

    await expect(
        page.locator('main p').filter({ hasText: /^Resolved$/ }).first()
    ).toBeVisible({ timeout: 15000 });
});



