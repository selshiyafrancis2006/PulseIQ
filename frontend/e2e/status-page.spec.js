import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const API = 'http://127.0.0.1:5051';

const expectAccessible = async (page) => {
    const { violations } = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa']).analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
    const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
};

test('owner publishes a status page and an incident; a phone visitor sees it', async ({ page, request, browser }) => {
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    const slug = `e2e-${suffix}`;

    const register = await request.post(`${API}/api/auth/register`, {
        data: { email: `e2e-sp-${suffix}@test.dev`, password: 'password123' }
    });
    expect(register.ok()).toBeTruthy();
    const { token } = await register.json();
    const headers = { Authorization: `Bearer ${token}` };

    const monitor = await request.post(`${API}/api/monitors`, {
        headers, data: { name: 'internal-e2e', url: 'https://example.com' }
    });
    expect(monitor.ok()).toBeTruthy();

    await page.addInitScript((value) => localStorage.setItem('token', value), token);
    await page.goto('/status-page');

    await page.getByLabel('Page title').fill('Acme Cloud');
    await page.getByLabel('Page address').fill(slug);
    await page.getByRole('checkbox', { name: 'internal-e2e' }).check();
    await page.getByLabel('Public name for internal-e2e').fill('Website');
    await page.getByRole('checkbox', { name: /Publish status page/ }).check();
    await page.getByRole('checkbox', { name: /Show response time charts/ }).check();
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByText('Status page settings saved.')).toBeVisible();

    await page.getByLabel('Incident title').fill('Checkout is slow');
    await page.getByLabel('Initial announcement').fill('We are investigating.');
    await page.getByRole('button', { name: 'Publish incident' }).click();
    await expect(page.getByText('Incident announcement created.')).toBeVisible();

    const visitor = await browser.newContext({ viewport: { width: 360, height: 740 } });
    const phone = await visitor.newPage();
    await phone.goto(`/status/${slug}`);
    await expect(phone.getByRole('heading', { name: 'Acme Cloud' })).toBeVisible();
    await expect(phone.getByText('Website', { exact: true })).toBeVisible();
    await expect(phone.getByRole('heading', { name: 'Checkout is slow' })).toBeVisible();
    await expect(phone.getByText('internal-e2e')).toHaveCount(0);
    await expectAccessible(phone);

    await phone.getByRole('link', { name: 'View incident history' }).click();
    await expect(phone.getByRole('heading', { name: /incident history/ })).toBeVisible();
    await expectAccessible(phone);
    await visitor.close();
});
