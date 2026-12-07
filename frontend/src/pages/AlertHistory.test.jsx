import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import AlertHistory from './AlertHistory';

const {
  acknowledgeAlert,
  fetchAlertHistory,
  fetchAlertHistoryVersion,
  fetchAlertFilterOptions,
} = vi.hoisted(() => ({
  acknowledgeAlert: vi.fn(),
  fetchAlertHistoryVersion: vi.fn(),
  fetchAlertHistory: vi.fn(),
  fetchAlertFilterOptions: vi.fn(),
}));

vi.mock('../services/alertHistory.service', () => ({
  fetchAlertHistory,
  fetchAlertFilterOptions,
  fetchAlertHistoryVersion,
  acknowledgeAlert,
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
}) {
  fetchAlertFilterOptions.mockResolvedValue(options);
}

describe('AlertHistory page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAlertsResponse();
    mockFilterOptions();
    fetchAlertHistoryVersion.mockResolvedValue('v1');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test('renders the Alert History heading and description', () => {
    render(<AlertHistory />);

    expect(
      screen.getByRole('heading', { name: 'Alert History' })
    ).toBeInTheDocument();

    expect(
      screen.getByText('Monitor system anomalies and triggered alerts')
    ).toBeInTheDocument();
  });

  test('fetches alerts from the API on mount', async () => {
    render(<AlertHistory />);

    await waitFor(() => {
      expect(fetchAlertHistory).toHaveBeenCalledWith({
        host: '',
        metric: '',
        status: '',
        severity: '',
        cursor: null,
      });
    });
  });

  test('renders alerts returned by the API', async () => {
    render(<AlertHistory />);

    expect(await screen.findByText('CPU USAGE')).toBeInTheDocument();
    expect(screen.getByText('MEMORY USAGE')).toBeInTheDocument();
    expect(screen.getByText('DISK USAGE')).toBeInTheDocument();
    expect(screen.getByText('HOST OFFLINE')).toBeInTheDocument();
  });

  test('displays summary counts calculated from all alerts', async () => {
    render(<AlertHistory />);

    await screen.findByText('HOST OFFLINE');

    expect(screen.getByText('Total Alerts').parentElement).toHaveTextContent('4');
    expect(screen.getByText('Active Alerts').parentElement).toHaveTextContent('3');
    expect(screen.getByText('Resolved Alerts').parentElement).toHaveTextContent('1');
    expect(screen.getByText('Warnings').parentElement).toHaveTextContent('1');
    expect(screen.getByText('Critical', { selector: 'p' }).parentElement).toHaveTextContent('2');
    expect(screen.getByText('Info', { selector: 'p' }).parentElement).toHaveTextContent('1');
  });

  test('shows triggered and resolved statuses for regular alerts', async () => {
    render(<AlertHistory />);

    await screen.findByText('CPU USAGE');

    expect(screen.getAllByText('Triggered')).toHaveLength(2);
    expect(screen.getByText('Resolved', { selector: 'p' })).toBeInTheDocument();
  });

  test('shows the host-offline explanation for offline alerts', async () => {
    render(<AlertHistory />);

    expect(await screen.findByText('HOST OFFLINE')).toBeInTheDocument();
    expect(screen.getByText('Host went offline')).toBeInTheDocument();
    expect(
      screen.getByText('No heartbeat received for more than 30 seconds.')
    ).toBeInTheDocument();
  });

  test('filters alerts by critical severity', async () => {
    render(<AlertHistory />);

    await screen.findByText('HOST OFFLINE');
    fireEvent.click(screen.getByRole('button', { name: 'critical' }));
    await waitFor(() => expect(screen.queryByText('MEMORY USAGE')).not.toBeInTheDocument());

    expect(screen.getByText('CPU USAGE')).toBeInTheDocument();
    expect(screen.getByText('HOST OFFLINE')).toBeInTheDocument();
    expect(screen.queryByText('MEMORY USAGE')).not.toBeInTheDocument();
    expect(screen.queryByText('DISK USAGE')).not.toBeInTheDocument();
  });

  test('filters alerts by warning severity', async () => {
    render(<AlertHistory />);

    await screen.findByText('HOST OFFLINE');
    fireEvent.click(screen.getByRole('button', { name: 'warning' }));
    await waitFor(() => expect(screen.queryByText('CPU USAGE')).not.toBeInTheDocument());

    expect(screen.getByText('MEMORY USAGE')).toBeInTheDocument();
    expect(screen.queryByText('CPU USAGE')).not.toBeInTheDocument();
    expect(screen.queryByText('DISK USAGE')).not.toBeInTheDocument();
    expect(screen.queryByText('HOST OFFLINE')).not.toBeInTheDocument();
  });

  test('offers and applies all severities accepted by the history API', async () => {
    render(<AlertHistory />);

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
    render(<AlertHistory />);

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
    render(<AlertHistory />);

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

    render(<AlertHistory />);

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

    render(<AlertHistory />);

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

    render(<AlertHistory />);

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

    render(<AlertHistory />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000);
    });

    expect(fetchAlertHistory).toHaveBeenCalledTimes(2);
  });

  test('does not poll while the tab is hidden and reloads on return', async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    visibility.mockReturnValue('visible');

    render(<AlertHistory />);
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

    render(<AlertHistory />);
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

    render(<AlertHistory />);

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
    mockFilterOptions({ hosts: [], metrics: ['cpu_usage'] });

    render(<AlertHistory />);

    await screen.findByText('CPU USAGE');

    await waitFor(() => {
      expect(fetchAlertFilterOptions).toHaveBeenCalledTimes(2);
    });
  });

  test('keeps showing alerts when the filter options fail to load', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchAlertFilterOptions.mockRejectedValue(new Error('options down'));

    render(<AlertHistory />);

    expect(await screen.findByText('CPU USAGE')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('stops polling after the page unmounts', async () => {
    vi.useFakeTimers();

    const { unmount } = render(<AlertHistory />);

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
    render(<AlertHistory />);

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
      expect(screen.getAllByText(/Acknowledged/)).toHaveLength(1);
    });

    expect(acknowledgeAlert).toHaveBeenCalledWith(1);

    expect(
      screen.getAllByRole('button', { name: 'Acknowledge' })
    ).toHaveLength(3);
  });

  test('keeps acknowledgement available and displays an error when the request fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    render(<AlertHistory />);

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

    render(<AlertHistory />);

    await screen.findByText('CPU USAGE');

    expect(screen.getAllByText(/Acknowledged/)).toHaveLength(1);
    expect(
      screen.getAllByRole('button', { name: 'Acknowledge' })
    ).toHaveLength(3);
  });

});
