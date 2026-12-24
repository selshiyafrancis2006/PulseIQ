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

  test('renders the Alert History heading and description', () => {
    renderAlertHistory();

    expect(
      screen.getByRole('heading', { name: 'Alert History' })
    ).toBeInTheDocument();

    expect(
      screen.getByText('Monitor system anomalies and triggered alerts')
    ).toBeInTheDocument();
  });

  test('fetches alerts from the API on mount', async () => {
    renderAlertHistory();

    await waitFor(() => {
      expect(fetchAlertHistory).toHaveBeenCalledWith({
        host: '',
        metric: '',
        status: '',
        severity: '',
        range: 'all',
        from: '',
        to: '',
        sort: 'newest',
        kind: '',
        rule: '',
        acknowledgement: '',
        search: '',
        cursor: null,
      });
    });
  });

  test('restores filters from a shared URL', async () => {
    renderAlertHistory(
      '/alerts/history?severity=critical&range=24h&sort=longest_open&status=active'
    );

    await waitFor(() => {
      expect(fetchAlertHistory).toHaveBeenCalledWith(
        expect.objectContaining({
          severity: 'critical',
          range: '24h',
          sort: 'longest_open',
          status: 'active',
          cursor: null,
        })
      );
    });

    expect(screen.getByRole('combobox', { name: 'Time range' })).toHaveValue('24h');
    expect(screen.getByRole('combobox', { name: 'Sort by' })).toHaveValue('longest_open');
    expect(screen.getByRole('combobox', { name: 'Status' })).toHaveValue('active');
  });

  test('restores kind, rule, and acknowledgement filters from a shared URL', async () => {
    mockFilterOptions({
      hosts: [],
      metrics: ['cpu_usage'],
      rules: [
        { value: 'alert:12', label: 'CPU > 80' },
        { value: 'process:5', label: 'nginx CPU' },
      ],
    });

    renderAlertHistory(
      '/alerts/history?kind=process&rule=process%3A5&acknowledgement=unacknowledged'
    );

    await screen.findByRole('option', { name: 'nginx CPU' });

    expect(screen.getByRole('combobox', { name: 'Kind' })).toHaveValue('process');
    expect(screen.getByRole('combobox', { name: 'Rule' })).toHaveValue('process:5');
    expect(screen.getByRole('combobox', { name: 'Rule' })).toHaveDisplayValue('nginx CPU');
    expect(screen.getByRole('combobox', { name: 'Acknowledgement' })).toHaveValue('unacknowledged');

    await waitFor(() => {
      expect(fetchAlertHistory).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'process',
          rule: 'process:5',
          acknowledgement: 'unacknowledged',
          cursor: null,
        })
      );
    });
  });

  test('writes kind, rule, and acknowledgement selections to the URL and API', async () => {
    mockFilterOptions({
      hosts: [],
      metrics: ['cpu_usage'],
      rules: [
        { value: 'alert:12', label: 'CPU > 80' },
        { value: 'process:5', label: 'nginx CPU' },
      ],
    });

    renderAlertHistory();

    await screen.findByText('HOST OFFLINE');

    fireEvent.change(screen.getByRole('combobox', { name: 'Kind' }), {
      target: { value: 'apm' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Rule' }), {
      target: { value: 'alert:12' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Acknowledgement' }), {
      target: { value: 'acknowledged' },
    });

    await waitFor(() => {
      expect(window.location.search).toBe(
        '?kind=apm&rule=alert%3A12&acknowledgement=acknowledged'
      );
      expect(fetchAlertHistory).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kind: 'apm',
          rule: 'alert:12',
          acknowledgement: 'acknowledged',
          cursor: null,
        })
      );
    });
  });
  test('writes selected filters to the URL and removes default values', async () => {
    renderAlertHistory();

    await screen.findByText('HOST OFFLINE');

    fireEvent.click(screen.getByRole('button', { name: 'critical' }));

    await waitFor(() => {
      expect(window.location.search).toBe('?severity=critical');
    });

    fireEvent.click(screen.getByRole('button', { name: 'all' }));

    await waitFor(() => {
      expect(window.location.search).toBe('');
    });
  });
  test('restores filter selections with browser Back and Forward', async () => {
    renderAlertHistory();

    await waitFor(() => {
      expect(fetchAlertHistory).toHaveBeenCalled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'critical' }));

    await waitFor(() => {
      expect(window.location.search).toBe('?severity=critical');
    });

    fireEvent.click(screen.getByRole('button', { name: 'warning' }));

    await waitFor(() => {
      expect(window.location.search).toBe('?severity=warning');
    });

    await act(async () => {
      window.history.back();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    await waitFor(() => {
      expect(window.location.search).toBe('?severity=critical');
      expect(fetchAlertHistory).toHaveBeenLastCalledWith(
        expect.objectContaining({ severity: 'critical', cursor: null })
      );
    });

    await act(async () => {
      window.history.forward();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    await waitFor(() => {
      expect(window.location.search).toBe('?severity=warning');
      expect(fetchAlertHistory).toHaveBeenLastCalledWith(
        expect.objectContaining({ severity: 'warning', cursor: null })
      );
    });
  });
  test('restores custom date range values from a shared URL', async () => {
    renderAlertHistory(
      '/alerts/history?range=custom&from=2026-12-01T09%3A00&to=2026-12-05T18%3A00'
    );

    expect(screen.getByRole('combobox', { name: 'Time range' })).toHaveValue('custom');
    expect(screen.getByLabelText('From')).toHaveValue('2026-12-01T09:00');
    expect(screen.getByLabelText('To')).toHaveValue('2026-12-05T18:00');

    await waitFor(() => {
      expect(fetchAlertHistory).toHaveBeenCalledWith(
        expect.objectContaining({
          range: 'custom',
          from: expect.any(String),
          to: expect.any(String),
          cursor: null,
        })
      );
    });
  });

  test('clears alert filters without removing unrelated URL parameters', async () => {
    renderAlertHistory(
      '/alerts/history?severity=critical&range=24h&sort=oldest&tab=overview'
    );

    await screen.findByText('HOST OFFLINE');

    fireEvent.click(screen.getByRole('button', { name: /clear filters/i }));

    await waitFor(() => {
      expect(window.location.search).toBe('?tab=overview');
    });
  });
  test('renders alerts returned by the API', async () => {
    renderAlertHistory();

    expect(await screen.findByText('CPU USAGE')).toBeInTheDocument();
    expect(screen.getByText('MEMORY USAGE')).toBeInTheDocument();
    expect(screen.getByText('DISK USAGE')).toBeInTheDocument();
    expect(screen.getByText('HOST OFFLINE')).toBeInTheDocument();
  });

  test('displays summary counts calculated from all alerts', async () => {
    renderAlertHistory();

    await screen.findByText('HOST OFFLINE');

    expect(screen.getByText('Total Alerts').parentElement).toHaveTextContent('4');
    expect(screen.getByText('Active Alerts').parentElement).toHaveTextContent('3');
    expect(screen.getByText('Resolved Alerts').parentElement).toHaveTextContent('1');
    expect(screen.getByText('Warnings').parentElement).toHaveTextContent('1');
    expect(screen.getByText('Critical', { selector: 'p' }).parentElement).toHaveTextContent('2');
    expect(screen.getByText('Info', { selector: 'p' }).parentElement).toHaveTextContent('1');
  });

  test('shows triggered and resolved statuses for regular alerts', async () => {
    renderAlertHistory();

    await screen.findByText('CPU USAGE');

    expect(screen.getAllByText('Triggered')).toHaveLength(2);
    expect(screen.getByText('Resolved', { selector: 'p' })).toBeInTheDocument();
  });

  test('shows the host-offline explanation for offline alerts', async () => {
    renderAlertHistory();

    expect(await screen.findByText('HOST OFFLINE')).toBeInTheDocument();
    expect(screen.getByText('Host went offline')).toBeInTheDocument();
    expect(
      screen.getByText('No heartbeat received for more than 30 seconds.')
    ).toBeInTheDocument();
  });

  test('filters alerts by critical severity', async () => {
    renderAlertHistory();

    await screen.findByText('HOST OFFLINE');
    fireEvent.click(screen.getByRole('button', { name: 'critical' }));
    await waitFor(() => expect(screen.queryByText('MEMORY USAGE')).not.toBeInTheDocument());

    expect(screen.getByText('CPU USAGE')).toBeInTheDocument();
    expect(screen.getByText('HOST OFFLINE')).toBeInTheDocument();
    expect(screen.queryByText('MEMORY USAGE')).not.toBeInTheDocument();
    expect(screen.queryByText('DISK USAGE')).not.toBeInTheDocument();
  });

  test('filters alerts by warning severity', async () => {
    renderAlertHistory();

    await screen.findByText('HOST OFFLINE');
    fireEvent.click(screen.getByRole('button', { name: 'warning' }));
    await waitFor(() => expect(screen.queryByText('CPU USAGE')).not.toBeInTheDocument());

    expect(screen.getByText('MEMORY USAGE')).toBeInTheDocument();
    expect(screen.queryByText('CPU USAGE')).not.toBeInTheDocument();
    expect(screen.queryByText('DISK USAGE')).not.toBeInTheDocument();
    expect(screen.queryByText('HOST OFFLINE')).not.toBeInTheDocument();
  });

  test('offers and applies all severities accepted by the history API', async () => {
    renderAlertHistory();

    await screen.findByText('HOST OFFLINE');

    expect(screen.getByRole('button', { name: 'critical' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'warning' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'info' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'info' }));

    await waitFor(() => {
      expect(screen.getByText('DISK USAGE')).toBeInTheDocument();
      expect(screen.queryByText('CPU USAGE')).not.toBeInTheDocument();
    });

    expect(screen.queryByText('MEMORY USAGE')).not.toBeInTheDocument();
    expect(screen.queryByText('HOST OFFLINE')).not.toBeInTheDocument();
  });

  test('restores all alerts when the all filter is selected', async () => {
    renderAlertHistory();

    await screen.findByText('HOST OFFLINE');
    fireEvent.click(screen.getByRole('button', { name: 'critical' }));
    await waitFor(() => expect(screen.queryByText('MEMORY USAGE')).not.toBeInTheDocument());

    expect(screen.queryByText('MEMORY USAGE')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'all' }));
    await waitFor(() => expect(screen.getByText('MEMORY USAGE')).toBeInTheDocument());

    expect(screen.getByText('CPU USAGE')).toBeInTheDocument();
    expect(screen.getByText('MEMORY USAGE')).toBeInTheDocument();
    expect(screen.getByText('DISK USAGE')).toBeInTheDocument();
    expect(screen.getByText('HOST OFFLINE')).toBeInTheDocument();
  });

  test('keeps summary counts based on all alerts when a filter is applied', async () => {
    renderAlertHistory();

    await screen.findByText('HOST OFFLINE');
    fireEvent.click(screen.getByRole('button', { name: 'warning' }));
    await waitFor(() => expect(screen.queryByText('CPU USAGE')).not.toBeInTheDocument());

    expect(screen.getByText('MEMORY USAGE')).toBeInTheDocument();
    expect(screen.queryByText('CPU USAGE')).not.toBeInTheDocument();

    expect(screen.getByText('Total Alerts').parentElement).toHaveTextContent('4');
    expect(screen.getByText('Warnings').parentElement).toHaveTextContent('1');
    expect(screen.getByText('Critical', { selector: 'p' }).parentElement).toHaveTextContent('2');
  });

  test('shows no alert cards when the API returns an empty array', async () => {
    mockAlertsResponse([]);

    renderAlertHistory();

    await waitFor(() => {
      expect(fetchAlertHistory).toHaveBeenCalled();
    });

    expect(screen.getByText('Total Alerts').parentElement).toHaveTextContent('0');
    expect(screen.queryByText('CPU USAGE')).not.toBeInTheDocument();
  });

  test('logs an API error without crashing the page', async () => {
    const error = new Error('Network unavailable');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchAlertHistory.mockRejectedValue(error);

    renderAlertHistory();

    await waitFor(() => {
      expect(consoleError).toHaveBeenCalledWith(
        'Failed to fetch alerts',
        error
      );
    });

    expect(
      screen.getByRole('heading', { name: 'Alert History' })
    ).toBeInTheDocument();
  });

  test('reloads the list only when the version changes', async () => {
    vi.useFakeTimers();

    renderAlertHistory();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });

    expect(fetchAlertHistoryVersion).toHaveBeenCalledTimes(1);
    expect(fetchAlertHistory).toHaveBeenCalledTimes(1);

    fetchAlertHistoryVersion.mockResolvedValue('v2');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });

    expect(fetchAlertHistory).toHaveBeenCalledTimes(2);
  });

  test('reloads the list once a minute even without a version change', async () => {
    vi.useFakeTimers();

    renderAlertHistory();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000);
    });

    expect(fetchAlertHistory).toHaveBeenCalledTimes(2);
  });

  test('does not poll while the tab is hidden and reloads on return', async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    visibility.mockReturnValue('visible');

    renderAlertHistory();
    await act(async () => {});

    visibility.mockReturnValue('hidden');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120000);
    });

    expect(fetchAlertHistory).toHaveBeenCalledTimes(1);
    expect(fetchAlertHistoryVersion).not.toHaveBeenCalled();

    visibility.mockReturnValue('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(fetchAlertHistory).toHaveBeenCalledTimes(2);
  });

  test('pages forward and back with cursors', async () => {
    fetchAlertHistory.mockImplementation(({ cursor }) =>
      Promise.resolve({
        alerts: [alerts[cursor ? 1 : 0]],
        total: 2,
        nextCursor: cursor ? null : 'second',
        version: 'v1',
        counts: {},
      })
    );

    renderAlertHistory();
    await screen.findByText('CPU USAGE');

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText('MEMORY USAGE');

    expect(fetchAlertHistory).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: 'second' })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    await screen.findByText('CPU USAGE');

    expect(fetchAlertHistory).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: null })
    );
  });

  test('loads the filter options once, not with every refresh', async () => {
    vi.useFakeTimers();

    renderAlertHistory();

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchAlertFilterOptions).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000);
    });

    expect(fetchAlertHistory).toHaveBeenCalledTimes(2);
    expect(fetchAlertFilterOptions).toHaveBeenCalledTimes(1);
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
    ).toHaveLength(3);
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
    ).toHaveLength(4);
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
    ).toHaveLength(3);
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
      expect(screen.getAllByRole('button', { name: 'Acknowledge' })).toHaveLength(4);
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
      expect(screen.getAllByRole('button', { name: 'Acknowledge' })).toHaveLength(4);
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
  });});
