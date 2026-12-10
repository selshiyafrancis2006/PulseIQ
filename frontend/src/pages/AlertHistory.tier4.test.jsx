import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import AlertHistory from './AlertHistory';

const service = vi.hoisted(() => ({
  acknowledgeAlert: vi.fn(),
  acknowledgeAlerts: vi.fn(),
  fetchAlertHistory: vi.fn(),
  fetchAlertHistoryVersion: vi.fn(),
  fetchAlertFilterOptions: vi.fn(),
  unacknowledgeAlerts: vi.fn(),
  exportAlertHistory: vi.fn(),
}));

vi.mock('../services/alertHistory.service', () => service);

const alert = (id, extra = {}) => ({
  id,
  severity: 'Warning',
  metric_name: 'cpu_usage',
  host_id: 7,
  host_name: `host-${id}`,
  current_value: 90,
  threshold_value: 80,
  timestamp: new Date(Date.UTC(2026, 10, 1, 5, id)).toISOString(),
  ...extra,
});

const page = (alerts, extra = {}) => ({
  alerts,
  total: alerts.length,
  nextCursor: null,
  version: 'v1',
  counts: { total: alerts.length, active: alerts.length },
  ...extra,
});

function renderAt(url = '/alert-history') {
  window.history.pushState({}, '', url);
  return render(
    <BrowserRouter>
      <AlertHistory />
    </BrowserRouter>
  );
}

const select = (name, value) =>
  fireEvent.change(screen.getByRole('combobox', { name }), { target: { value } });

const lastRequest = () => service.fetchAlertHistory.mock.calls.at(-1)[0];

// Runs one poll that finds a new version.
async function pollWithChange(version = 'v2') {
  service.fetchAlertHistoryVersion.mockResolvedValue(version);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10000);
  });
}

const cardOrder = () =>
  screen
    .getAllByRole('button', { name: /^View details of alert/ })
    .map((button) => button.getAttribute('aria-label'));

describe('AlertHistory page: filters, errors, paging and updates', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    service.fetchAlertHistory.mockResolvedValue(page([alert(1)]));
    service.fetchAlertHistoryVersion.mockResolvedValue('v1');
    service.fetchAlertFilterOptions.mockResolvedValue({
      hosts: [{ id: 7, name: 'web-1' }],
      metrics: ['cpu_usage', 'memory_usage'],
      rules: [],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test.each([
    ['Host', '7', 'host', '?host=7'],
    ['Metric', 'memory_usage', 'metric', '?metric=memory_usage'],
    ['Status', 'resolved', 'status', '?status=resolved'],
  ])('the %s filter reaches the API and the URL', async (label, value, key, search) => {
    renderAt();
    await screen.findByRole('option', { name: 'web-1' });

    select(label, value);

    await waitFor(() => expect(lastRequest()).toMatchObject({ [key]: value, cursor: null }));
    expect(window.location.search).toBe(search);
  });

  test('shows the error banner, keeps the alerts and recovers on Retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    renderAt();
    await screen.findByText('host-1');

    service.fetchAlertHistory.mockRejectedValueOnce(new Error('Server unavailable'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Server unavailable');
    expect(screen.getByText('host-1')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  test('goes back one page when the current page empties', async () => {
    service.fetchAlertHistory.mockImplementation(({ cursor }) =>
      Promise.resolve(
        cursor ? page([], { total: 1 }) : page([alert(1)], { nextCursor: 'second' })
      )
    );
    renderAt();
    await screen.findByText('host-1');

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));

    await waitFor(() => {
      expect(service.fetchAlertHistory).toHaveBeenCalledTimes(3);
      expect(lastRequest()).toMatchObject({ cursor: null });
    });
    expect(await screen.findByText(/Page 1/)).toBeInTheDocument();
  });

  test('shows placeholders until the first page arrives', async () => {
    let finish;
    service.fetchAlertHistory.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    renderAt();

    expect(screen.getAllByTestId('alert-skeleton')).toHaveLength(3);
    expect(screen.getByRole('status')).toHaveTextContent('Loading alerts');

    await act(async () => finish(page([alert(1)])));

    expect(screen.queryByTestId('alert-skeleton')).not.toBeInTheDocument();
  });

  test('announces new alerts instead of moving the cards', async () => {
    vi.useFakeTimers();
    renderAt();
    await act(async () => {});

    service.fetchAlertHistory.mockResolvedValue(
      page([alert(2), alert(1, { resolved_at: '2026-11-01T06:00:00.000Z' })], { version: 'v2' })
    );
    await pollWithChange();

    // The card on screen is updated in place; the new one waits.
    expect(cardOrder()).toEqual(['View details of alert 1']);
    expect(screen.getByText('Resolved', { selector: 'p' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '1 new alert. Show' }));
    await act(async () => {});

    expect(cardOrder()).toEqual(['View details of alert 2', 'View details of alert 1']);
    expect(screen.queryByRole('button', { name: /new alert/ })).not.toBeInTheDocument();
  });

  test('applies a change that brings no new alert straight away', async () => {
    vi.useFakeTimers();
    service.fetchAlertHistory.mockResolvedValue(page([alert(2), alert(1)]));
    renderAt();
    await act(async () => {});

    service.fetchAlertHistory.mockResolvedValue(page([alert(1)], { version: 'v2' }));
    await pollWithChange();

    expect(cardOrder()).toEqual(['View details of alert 1']);
    expect(screen.queryByRole('button', { name: /new alert/ })).not.toBeInTheDocument();
  });

  test('shows when the list was last updated', async () => {
    renderAt();

    expect(await screen.findByText(/^Last updated/)).toBeInTheDocument();
  });

  test('marks the chosen severity as pressed', async () => {
    renderAt('/alert-history?severity=warning');
    await screen.findByText('host-1');

    expect(screen.getByRole('button', { name: 'warning' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'all' })).toHaveAttribute('aria-pressed', 'false');
  });
});
