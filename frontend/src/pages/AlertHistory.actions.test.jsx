import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import AlertHistory from './AlertHistory';
import { BrowserRouter } from 'react-router-dom';

function renderAlertHistory(url = '/alerts/history') {
  window.history.pushState({}, '', url);
  return render(
    <BrowserRouter>
      <AlertHistory />
    </BrowserRouter>
  );
}

const {
  acknowledgeAlert,
  acknowledgeAlerts,
  fetchAlertHistory,
  fetchAlertHistoryVersion,
  fetchAlertFilterOptions,
  fetchAlertDetails,
  unacknowledgeAlerts,
  exportAlertHistory,
} = vi.hoisted(() => ({
  acknowledgeAlert: vi.fn(),
  acknowledgeAlerts: vi.fn(),
  fetchAlertHistoryVersion: vi.fn(),
  fetchAlertHistory: vi.fn(),
  fetchAlertFilterOptions: vi.fn(),
  fetchAlertDetails: vi.fn(),
  unacknowledgeAlerts: vi.fn(),
  exportAlertHistory: vi.fn(),
}));

vi.mock('../services/alertHistory.service', () => ({
  fetchAlertHistory,
  fetchAlertFilterOptions,
  fetchAlertHistoryVersion,
  fetchAlertDetails,
  acknowledgeAlert,
  acknowledgeAlerts,
  unacknowledgeAlerts,
  exportAlertHistory,
}));

const alerts = [
  {
    id: 1,
    severity: 'critical',
    metric_name: 'cpu_usage',
    current_value: 95,
    threshold_value: 80,
    timestamp: '2026-11-01T05:00:00.000Z',
  },
  {
    id: 2,
    severity: 'warning',
    metric_name: 'memory_usage',
    current_value: 88,
    threshold_value: 85,
    timestamp: '2026-11-01T05:01:00.000Z',
  },
  {
    id: 3,
    severity: 'info',
    metric_name: 'disk_usage',
    current_value: 40,
    threshold_value: 90,
    resolved_at: '2026-11-01T05:10:00.000Z',
    timestamp: '2026-11-01T05:02:00.000Z',
  },
  {
    id: 4,
    severity: 'critical',
    metric_name: 'host_offline',
    current_value: null,
    threshold_value: null,
    timestamp: '2026-11-01T05:03:00.000Z',
  },
];

function mockAlertsResponse(data = alerts) {
  fetchAlertHistory.mockImplementation(({ severity = '' } = {}) => {
    const filteredAlerts = severity
      ? data.filter(alert => alert.severity === severity)
      : data;

    return Promise.resolve({
      alerts: filteredAlerts,
      total: data.length,
      nextCursor: null,
      version: 'v1',
      counts: {
        total: data.length,
        active: data.filter(alert =>
          !alert.resolved_at && alert.metric_name !== 'host_recovered'
        ).length,
        resolved: data.filter(alert => alert.resolved_at && alert.metric_name !== 'host_recovered').length,
        warning: data.filter(alert => alert.severity === 'warning').length,
        critical: data.filter(alert => alert.severity === 'critical').length,
        info: data.filter(alert => alert.severity === 'info').length,
      },
    });
  });
}

// The menus know every metric in the sample alerts, so nothing looks new.
function mockFilterOptions(options = {
  hosts: [],
  metrics: ['cpu_usage', 'memory_usage', 'disk_usage', 'host_offline'],
  rules: [],
}) {
  fetchAlertFilterOptions.mockResolvedValue(options);
}

describe('AlertHistory page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAlertsResponse();
    mockFilterOptions();
    fetchAlertHistoryVersion.mockResolvedValue('v1');
    fetchAlertDetails.mockResolvedValue({
      chart: null,
      rule: null,
      rule_source: "current",
      delivery_tracked: false,
      deliveries: [],
      events: [],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test('refreshes the filter options when an alert shows a metric they lack', async () => {
    mockFilterOptions({ hosts: [], metrics: ['cpu_usage'], rules: [] });

    renderAlertHistory();

    await screen.findByText('CPU USAGE');

    await waitFor(() => {
      expect(fetchAlertFilterOptions).toHaveBeenCalledTimes(2);
    });
  });

  test('keeps showing alerts when the filter options fail to load', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchAlertFilterOptions.mockRejectedValue(new Error('options down'));

    renderAlertHistory();

    expect(await screen.findByText('CPU USAGE')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('stops polling after the page unmounts', async () => {
    vi.useFakeTimers();

    const { unmount } = renderAlertHistory();

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchAlertHistory).toHaveBeenCalledTimes(1);

    unmount();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20000);
    });

    expect(fetchAlertHistory).toHaveBeenCalledTimes(1);
  });
  test('acknowledges an alert and updates its card', async () => {
    renderAlertHistory();

    await screen.findByText('HOST OFFLINE');

    const acknowledgedAt = '2026-11-01T06:00:00.000Z';

    acknowledgeAlert.mockResolvedValueOnce({
      acknowledged_at: acknowledgedAt,
      acknowledged_by: 42,
    });

    fireEvent.click(
      screen.getAllByRole('button', { name: 'Acknowledge' })[0]
    );

    await waitFor(() => {
      expect(screen.getAllByText(/^Acknowledged/).filter((element) => element.tagName === 'SPAN')).toHaveLength(1);
    });

    expect(acknowledgeAlert).toHaveBeenCalledWith(1);

    expect(
      screen.getAllByRole('button', { name: 'Acknowledge' })
    ).toHaveLength(2);
  });

  test('keeps acknowledgement available and displays an error when the request fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    renderAlertHistory();

    await screen.findByText('HOST OFFLINE');

    acknowledgeAlert.mockRejectedValueOnce(new Error('nope'));

    fireEvent.click(
      screen.getAllByRole('button', { name: 'Acknowledge' })[0]
    );

    expect(
      await screen.findByRole('alert')
    ).toHaveTextContent(
      'Could not acknowledge this alert. Please try again.'
    );

    expect(
      screen.getAllByRole('button', { name: 'Acknowledge' })
    ).toHaveLength(3);
  });

  test('shows acknowledged status without an acknowledge button for an already acknowledged alert', async () => {
    mockAlertsResponse(
      alerts.map(alert =>
        alert.id === 1
          ? {
            ...alert,
            acknowledged_at: '2026-11-01T06:00:00.000Z',
            acknowledged_by: 42,
          }
          : alert
      )
    );

    renderAlertHistory();

    await screen.findByText('CPU USAGE');

    expect(screen.getAllByText(/^Acknowledged/).filter((element) => element.tagName === 'SPAN')).toHaveLength(1);
    expect(
      screen.getAllByRole('button', { name: 'Acknowledge' })
    ).toHaveLength(2);
  });


  test('keeps the alert card and open drawer synchronized after unacknowledging', async () => {
    mockAlertsResponse(
      alerts.map(alert =>
        alert.id === 1
          ? { ...alert, acknowledged_at: '2026-11-01T06:00:00.000Z', acknowledged_by: 42 }
          : alert
      )
    );
    unacknowledgeAlerts.mockResolvedValueOnce([1]);

    renderAlertHistory();
    await screen.findByText('CPU USAGE');

    fireEvent.click(
      screen.getByRole('button', { name: 'View details of alert 1' })
    );

    expect(await screen.findByRole('dialog', { name: 'Alert details' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unacknowledge alert' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Unacknowledge alert' }));

    await waitFor(() => {
      expect(unacknowledgeAlerts).toHaveBeenCalledWith([1]);
      expect(screen.queryByRole('button', { name: 'Unacknowledge alert' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Acknowledge alert' })).toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: 'Select alert 1' })).toBeInTheDocument();
    });

    expect(screen.queryByRole('button', { name: 'Unacknowledge' })).not.toBeInTheDocument();
  });
  test('persistently unacknowledges an alert from its card', async () => {
    mockAlertsResponse(
      alerts.map(alert =>
        alert.id === 1
          ? { ...alert, acknowledged_at: '2026-11-01T06:00:00.000Z', acknowledged_by: 42 }
          : alert
      )
    );
    unacknowledgeAlerts.mockResolvedValueOnce([1]);

    renderAlertHistory();
    await screen.findByText('CPU USAGE');

    fireEvent.click(screen.getByRole('button', { name: 'Unacknowledge' }));

    await waitFor(() => {
      expect(unacknowledgeAlerts).toHaveBeenCalledWith([1]);
      expect(screen.getAllByRole('button', { name: 'Acknowledge' })).toHaveLength(3);
    });

    expect(screen.queryByRole('button', { name: 'Unacknowledge' })).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Select alert 1' })).toBeInTheDocument();
  });

  test('disables the card unacknowledge button while the request is pending', async () => {
    mockAlertsResponse(
      alerts.map(alert =>
        alert.id === 1
          ? { ...alert, acknowledged_at: '2026-11-01T06:00:00.000Z', acknowledged_by: 42 }
          : alert
      )
    );

    let resolveRequest;
    unacknowledgeAlerts.mockReturnValueOnce(
      new Promise(resolve => {
        resolveRequest = resolve;
      })
    );

    renderAlertHistory();
    await screen.findByText('CPU USAGE');

    fireEvent.click(screen.getByRole('button', { name: 'Unacknowledge' }));

    expect(screen.getByRole('button', { name: 'Unacknowledging...' })).toBeDisabled();

    await act(async () => {
      resolveRequest([1]);
    });

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Acknowledge' })).toHaveLength(3);
    });
  });

  test('keeps an alert acknowledged when the API returns no reverted IDs', async () => {
    mockAlertsResponse(
      alerts.map(alert =>
        alert.id === 1
          ? { ...alert, acknowledged_at: '2026-11-01T06:00:00.000Z', acknowledged_by: 42 }
          : alert
      )
    );
    unacknowledgeAlerts.mockResolvedValueOnce([]);

    renderAlertHistory();
    await screen.findByText('CPU USAGE');

    fireEvent.click(screen.getByRole('button', { name: 'Unacknowledge' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This acknowledgement could not be undone.'
    );
    expect(screen.getByRole('button', { name: 'Unacknowledge' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Select alert 1' })).not.toBeInTheDocument();
  });

  test('displays an error and keeps the alert acknowledged when unacknowledgement fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockAlertsResponse(
      alerts.map(alert =>
        alert.id === 1
          ? { ...alert, acknowledged_at: '2026-11-01T06:00:00.000Z', acknowledged_by: 42 }
          : alert
      )
    );
    unacknowledgeAlerts.mockRejectedValueOnce(new Error('Undo request failed'));

    renderAlertHistory();
    await screen.findByText('CPU USAGE');

    fireEvent.click(screen.getByRole('button', { name: 'Unacknowledge' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Undo request failed');
    expect(screen.getByRole('button', { name: 'Unacknowledge' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Select alert 1' })).not.toBeInTheDocument();
  });
  test('allows selection only for active unacknowledged alerts', async () => {
    renderAlertHistory();
    await screen.findByText('CPU USAGE');

    expect(screen.getByRole('checkbox', { name: 'Select alert 1' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Select alert 2' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Select alert 3' })).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Select alert 4' })).toBeInTheDocument();
  });

  test('selects all eligible alerts visible on the current page', async () => {
    renderAlertHistory();
    await screen.findByText('CPU USAGE');

    fireEvent.click(screen.getByRole('button', { name: 'Select all eligible visible' }));

    expect(screen.getByRole('checkbox', { name: 'Select alert 1' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select alert 2' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select alert 4' })).toBeChecked();
    expect(screen.queryByRole('checkbox', { name: 'Select alert 3' })).not.toBeInTheDocument();
  });

  test('bulk acknowledges selected alerts and displays the result', async () => {
    renderAlertHistory();
    await screen.findByText('CPU USAGE');

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select alert 1' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select alert 2' }));

    acknowledgeAlerts.mockResolvedValueOnce({
      requestedCount: 2,
      acknowledgedCount: 2,
      skippedCount: 0,
      alerts: [
        { id: 1, acknowledged_at: '2026-11-01T06:00:00.000Z', acknowledged_by: 42 },
        { id: 2, acknowledged_at: '2026-11-01T06:00:00.000Z', acknowledged_by: 42 },
      ],
    });

    fireEvent.click(screen.getByRole('button', { name: /Acknowledge selected \(2\)/ }));

    expect(acknowledgeAlerts).toHaveBeenCalledWith([1, 2]);
    expect(await screen.findByRole('status')).toHaveTextContent('Acknowledged 2 of 2. Skipped 0.');
    expect(screen.queryByRole('checkbox', { name: 'Select alert 1' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Select alert 2' })).not.toBeInTheDocument();
  });

  test('retains selection and displays an error when bulk acknowledgement fails', async () => {
    renderAlertHistory();
    await screen.findByText('CPU USAGE');

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select alert 1' }));
    acknowledgeAlerts.mockRejectedValueOnce(new Error('Bulk request failed'));

    fireEvent.click(screen.getByRole('button', { name: /Acknowledge selected \(1\)/ }));

    expect(await screen.findByText('Bulk request failed')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Select alert 1' })).toBeChecked();
  });

  test('sends the note and can undo the acknowledgement', async () => {
    renderAlertHistory();
    await screen.findByText('CPU USAGE');
    acknowledgeAlert.mockResolvedValueOnce({
      acknowledged_at: '2026-11-01T06:00:00.000Z',
      ack_note: 'checking',
    });
    unacknowledgeAlerts.mockResolvedValueOnce([1]);

    fireEvent.change(screen.getByLabelText(/Note for the next/), {
      target: { value: ' checking ' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Acknowledge' })[0]);

    expect(acknowledgeAlert).toHaveBeenCalledWith(1, 'checking');
    expect(await screen.findByText('Note: checking')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));

    await waitFor(() => expect(screen.queryByText('Note: checking')).not.toBeInTheDocument());
    expect(unacknowledgeAlerts).toHaveBeenCalledWith([1]);
    expect(screen.getByRole('checkbox', { name: 'Select alert 1' })).toBeInTheDocument();
  });

  test('does not send a banner Undo request while the card unacknowledge request is pending', async () => {
    renderAlertHistory();
    await screen.findByText('CPU USAGE');

    acknowledgeAlert.mockResolvedValueOnce({
      acknowledged_at: '2026-11-01T06:00:00.000Z',
    });

    let resolveRequest;
    unacknowledgeAlerts.mockReturnValueOnce(
      new Promise(resolve => {
        resolveRequest = resolve;
      })
    );

    fireEvent.click(screen.getAllByRole('button', { name: 'Acknowledge' })[0]);
    await screen.findByRole('button', { name: 'Unacknowledge' });

    fireEvent.click(screen.getByRole('button', { name: 'Unacknowledge' }));
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));

    expect(unacknowledgeAlerts).toHaveBeenCalledTimes(1);
    expect(unacknowledgeAlerts).toHaveBeenCalledWith([1]);

    resolveRequest([1]);

    await waitFor(() => {
      expect(screen.getByRole('checkbox', { name: 'Select alert 1' })).toBeInTheDocument();
    });
  });

  test('disables card unacknowledge while the banner Undo request is pending', async () => {
    renderAlertHistory();
    await screen.findByText('CPU USAGE');

    acknowledgeAlert.mockResolvedValueOnce({
      acknowledged_at: '2026-11-01T06:00:00.000Z',
    });

    let resolveRequest;
    unacknowledgeAlerts.mockReturnValueOnce(
      new Promise(resolve => {
        resolveRequest = resolve;
      })
    );

    fireEvent.click(screen.getAllByRole('button', { name: 'Acknowledge' })[0]);
    await screen.findByRole('button', { name: 'Undo' });

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Unacknowledging...' })).toBeDisabled();
    });

    expect(unacknowledgeAlerts).toHaveBeenCalledTimes(1);
    expect(unacknowledgeAlerts).toHaveBeenCalledWith([1]);

    resolveRequest([1]);

    await waitFor(() => {
      expect(screen.getByRole('checkbox', { name: 'Select alert 1' })).toBeInTheDocument();
    });
  });
  test('exports with the current filters and reports a failure', async () => {
    renderAlertHistory('/alerts/history?severity=critical');
    await screen.findByText('CPU USAGE');
    exportAlertHistory.mockRejectedValueOnce(new Error('Too many exports.'));

    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));

    expect(await screen.findByText('Too many exports.')).toBeInTheDocument();
    expect(exportAlertHistory).toHaveBeenCalledWith(
      expect.objectContaining({ severity: 'critical' })
    );
  });

  test('reads search from the URL and passes it to the history API', async () => {
    fetchAlertHistory.mockResolvedValueOnce({
      alerts: [],
      total: 0,
      nextCursor: null,
      version: 'v1',
      counts: { total: 0, active: 0, resolved: 0, warning: 0, critical: 0, info: 0 },
    });

    renderAlertHistory('/alerts/history?search=cpu');

    expect(await screen.findByText('No alerts match these filters.')).toBeInTheDocument();
    expect(fetchAlertHistory).toHaveBeenCalledWith(
      expect.objectContaining({ search: 'cpu' })
    );
    expect(screen.getByRole('searchbox', { name: 'Search alerts' })).toHaveValue('cpu');
  });

  test('replaces browser history while typing in search', async () => {
    renderAlertHistory();

    const initialHistoryLength = window.history.length;
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search alerts' }), {
      target: { value: 'cpu' },
    });

    await waitFor(() => {
      expect(window.location.search).toBe('?search=cpu');
    });

    expect(window.history.length).toBe(initialHistoryLength);
    await waitFor(() => {
      expect(fetchAlertHistory).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: 'cpu' })
      );
    });
  });
});
