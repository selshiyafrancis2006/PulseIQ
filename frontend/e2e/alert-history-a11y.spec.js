import { test, expect } from '@playwright/test';

const API = 'http://127.0.0.1:5051';

test('alert history has no WCAG A/AA violations (axe)', async ({ page, request }) => {
    // Optional dependency: npm install -D @axe-core/playwright
    const axe = await import('@axe-core/playwright').catch(() => null);
    test.skip(!axe, '@axe-core/playwright is not installed');

    const response = await request.post(`${API}/api/auth/register`, {
        data: {
            email: `e2e-a11y-${Date.now()}@test.dev`,
            password: 'password123'
        }
    });
    expect(response.ok()).toBeTruthy();
    const { token } = await response.json();

    // One alert (the default disk rule), so a card is checked too.
    const host = await request.post(`${API}/api/hosts/register`, {
        headers: { Authorization: `Bearer ${token}` },
        data: { name: `a11y-${Date.now()}` }
    });
    expect(host.ok()).toBeTruthy();

    const sample = await request.post(`${API}/api/agent/metrics`, {
        headers: { 'x-api-key': (await host.json()).api_key },
        data: {
            cpu_usage: 10, memory_usage: 30, disk_usage: 95,
            network_in: 10, network_out: 5,
            sample_id: crypto.randomUUID(),
            collected_at: new Date().toISOString()
        }
    });
    expect(sample.ok()).toBeTruthy();

    await page.addInitScript((value) => localStorage.setItem('token', value), token);
    await page.goto('/alert-history');
    await expect(page.getByRole('button', { name: /^View details of alert/ }))
        .toBeVisible({ timeout: 30000 });

    const AxeBuilder = axe.default ?? axe.AxeBuilder;
    const results = await new AxeBuilder({ page })
        .include('main')
        .withTags(['wcag2a', 'wcag2aa'])
        .analyze();

    expect(results.violations).toEqual([]);
});
