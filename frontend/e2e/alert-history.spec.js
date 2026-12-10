import { test, expect } from '@playwright/test';

const API = 'http://127.0.0.1:5051';

async function ok(response) {
    expect(response.ok(), `${response.url()} answered ${response.status()}`).toBeTruthy();
    return response.json();
}

// A new account with one CPU rule, so every host that breaches raises exactly
// one alert.
async function createAccount(request) {
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const { token } = await ok(await request.post(`${API}/api/auth/register`, {
        data: { email: `e2e-history-${suffix}@test.dev`, password: 'password123' }
    }));
    const headers = { Authorization: `Bearer ${token}` };

    const rules = await ok(await request.get(`${API}/api/alert-rules`, { headers }));
    for (const rule of rules) {
        await ok(await request.delete(`${API}/api/alert-rules/${rule.id}`, { headers }));
    }

    await ok(await request.post(`${API}/api/alert-rules`, {
        headers,
        data: {
            metric_name: 'cpu_usage', operator: '>', threshold: 80,
            critical_threshold: 95, duration: 1
        }
    }));

    return { token, headers, suffix };
}

async function raiseAlert(request, { headers, suffix }, number, cpuUsage) {
    const host = await ok(await request.post(`${API}/api/hosts/register`, {
        headers,
        data: { name: `history-${number}-${suffix}` }
    }));

    await ok(await request.post(`${API}/api/agent/metrics`, {
        headers: { 'x-api-key': host.api_key },
        data: {
            cpu_usage: cpuUsage,
            memory_usage: 30,
            disk_usage: 20,
            network_in: 10,
            network_out: 5,
            sample_id: crypto.randomUUID(),
            collected_at: new Date().toISOString()
        }
    }));
}

const totalAlerts = async (request, { headers }) =>
    (await ok(await request.get(`${API}/api/alerts/history`, { headers }))).total;

test('alert history: filter, paginate, acknowledge and see new alerts', async ({ page, request }) => {
    test.setTimeout(120000);

    const account = await createAccount(request);

    // 25 alerts: more than one page of 20. The first three are critical.
    for (let number = 1; number <= 25; number += 1) {
        await raiseAlert(request, account, number, number <= 3 ? 99 : 85);
    }

    await expect.poll(() => totalAlerts(request, account), { timeout: 30000 }).toBe(25);

    await page.addInitScript(
        (token) => localStorage.setItem('token', token),
        account.token
    );
    await page.goto('/alert-history');

    const cards = page.getByRole('button', { name: /^View details of alert/ });
    const next = page.getByRole('button', { name: 'Next' });
    const previous = page.getByRole('button', { name: 'Previous' });
    const critical = page.getByRole('button', { name: 'critical', exact: true });
    const all = page.getByRole('button', { name: 'all', exact: true });

    // Paging
    await expect(cards).toHaveCount(20);
    await next.click();
    await expect(cards).toHaveCount(5);
    await previous.click();
    await expect(cards).toHaveCount(20);

    // Filtering, kept in the URL across a reload
    await critical.click();
    await expect(cards).toHaveCount(3);
    await expect(page).toHaveURL(/severity=critical/);
    await page.reload();
    await expect(cards).toHaveCount(3);
    await expect(critical).toHaveAttribute('aria-pressed', 'true');
    await all.click();
    await expect(cards).toHaveCount(20);

    // Acknowledging one alert, then the rest of the page
    await page.getByRole('button', { name: 'Acknowledge', exact: true }).first().click();
    await expect(page.getByText('1 alert acknowledged.')).toBeVisible();

    await page.getByRole('button', { name: 'Select all eligible visible' }).click();
    await page.getByRole('button', { name: 'Acknowledge selected (19)' }).click();
    await expect(page.getByText('Acknowledged 19 of 19. Skipped 0.')).toBeVisible();

    await page.getByRole('combobox', { name: 'Acknowledgement' }).selectOption('unacknowledged');
    await expect(cards).toHaveCount(5);
    await page.getByRole('button', { name: 'Clear filters' }).first().click();
    await expect(cards).toHaveCount(20);

    // A new alert is announced and only shown when asked for
    await raiseAlert(request, account, 26, 85);

    const banner = page.getByRole('button', { name: '1 new alert. Show' });
    await expect(banner).toBeVisible({ timeout: 30000 });
    // The card's host link; the host menu may already know the name.
    const newHost = page.getByRole('link', { name: `history-26-${account.suffix}`, exact: true });
    await expect(newHost).toHaveCount(0);

    await banner.click();
    await expect(newHost).toBeVisible();
});
