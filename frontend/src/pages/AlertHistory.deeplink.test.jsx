import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import AlertHistory from './AlertHistory';

const {
  fetchAlertDetails,
  fetchAlertHistory,
  fetchAlertHistoryVersion,
  fetchAlertFilterOptions,
} = vi.hoisted(() => ({
  fetchAlertDetails: vi.fn(),
  fetchAlertHistory: vi.fn(),
  fetchAlertHistoryVersion: vi.fn(),
  fetchAlertFilterOptions: vi.fn(),
}));

vi.mock('../services/alertHistory.service', () => ({
  fetchAlertDetails,
  fetchAlertHistory,
  fetchAlertHistoryVersion,
  fetchAlertFilterOptions,
  acknowledgeAlert: vi.fn(),
  acknowledgeAlerts: vi.fn(),
  unacknowledgeAlerts: vi.fn(),
  exportAlertHistory: vi.fn(),
}));

// The drawer has its own tests; here it only has to show which alert opened.
vi.mock('../components/alerts/AlertDetailDrawer', () => ({
  default: ({ alert, onClose }) => (
    <div role="dialog" aria-label="Alert details">
      Drawer for alert {alert.id}
      <button type="button" onClick={onClose}>Close drawer</button>
    </div>
  ),
}));

const listed = {
  id: 1,
  severity: 'critical',
  metric_name: 'cpu_usage',
  current_value: 95,
  threshold_value: 80,
  timestamp: '2026-11-01T05:00:00.000Z',
};

function renderPage(url) {
  window.history.pushState({}, '', url);

  return render(
    <BrowserRouter>
      <AlertHistory />
    </BrowserRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();

  fetchAlertHistory.mockResolvedValue({
    alerts: [listed],
    total: 1,
    nextCursor: null,
    version: 'v1',
    counts: { total: 1, active: 1, resolved: 0, warning: 0, critical: 1, info: 0 },
  });
  fetchAlertHistoryVersion.mockResolvedValue('v1');
  fetchAlertFilterOptions.mockResolvedValue({
    hosts: [],
    metrics: ['cpu_usage'],
    rules: [],
  });
});

describe('Alert History deep link', () => {
  test('opens an alert that is not on the page by fetching it', async () => {
    fetchAlertDetails.mockResolvedValue({ alert: { ...listed, id: 99 } });

    renderPage('/alert-history?alert=99');

    expect(await screen.findByText('Drawer for alert 99')).toBeInTheDocument();
    expect(fetchAlertDetails).toHaveBeenCalledWith(99);
  });

  test('uses the alert already in the list without another request', async () => {
    renderPage('/alert-history?alert=1');

    expect(await screen.findByText('Drawer for alert 1')).toBeInTheDocument();
    expect(fetchAlertDetails).not.toHaveBeenCalled();
  });

  test('opening from a card puts the id in the URL and closing removes it', async () => {
    renderPage('/alert-history');

    fireEvent.click(await screen.findByRole('button', { name: /view details of alert 1/i }));

    expect(await screen.findByText('Drawer for alert 1')).toBeInTheDocument();
    expect(window.location.search).toContain('alert=1');

    fireEvent.click(screen.getByRole('button', { name: 'Close drawer' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(window.location.search).not.toContain('alert=');
  });

  test('says so and drops the link when the alert does not exist', async () => {
    fetchAlertDetails.mockRejectedValue(
      new Error('That alert was not found. It may have been removed.')
    );

    renderPage('/alert-history?alert=12345');

    expect(await screen.findByText(/was not found/i)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(window.location.search).not.toContain('alert='));
  });

  test('ignores a link that is not a valid id', async () => {
    renderPage('/alert-history?alert=abc');

    await screen.findByRole('button', { name: /view details of alert 1/i });

    expect(fetchAlertDetails).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});