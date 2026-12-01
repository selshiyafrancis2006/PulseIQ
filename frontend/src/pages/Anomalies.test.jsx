import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Anomalies from './Anomalies';

const { apiGet, useHosts } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  useHosts: vi.fn(),
}));

vi.mock('../services/api', () => ({
  default: { get: apiGet },
}));

vi.mock('../hooks/useHosts', () => ({
  default: useHosts,
}));

const hostsState = (overrides = {}) => ({
  hosts: [
    { id: 1, name: 'web-1' },
    { id: 2, name: 'db-1' },
  ],
  selectedHostId: 1,
  setSelectedHostId: vi.fn(),
  loading: false,
  error: '',
  ...overrides,
});

const anomaly = (overrides = {}) => ({
  id: 10,
  metric_name: 'cpu_usage',
  value: 92.4,
  baseline_mean: 31.2,
  baseline_stddev: 4.1,
  deviation_score: 7.6,
  timestamp: '2026-11-23T10:00:00.000Z',
  ...overrides,
});

describe('Anomalies page', () => {
  let errorSpy;

  beforeEach(() => {
    vi.clearAllMocks();
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    useHosts.mockReturnValue(hostsState());
    apiGet.mockResolvedValue({ data: [] });
  });

  afterEach(() => {
    cleanup();
    errorSpy.mockRestore();
  });

  test('shows an empty state instead of loading forever when the user has no hosts', async () => {
    useHosts.mockReturnValue(hostsState({ hosts: [], selectedHostId: null }));

    render(<Anomalies />);

    expect(await screen.findByText(/No hosts yet/i)).toBeInTheDocument();
    expect(screen.queryByText('Loading...')).not.toBeInTheDocument();
    expect(apiGet).not.toHaveBeenCalled();
  });

  test('shows the hosts error when hosts could not be loaded', () => {
    useHosts.mockReturnValue(
      hostsState({ hosts: [], selectedHostId: null, error: 'Unable to load hosts.' })
    );

    render(<Anomalies />);

    expect(screen.getByRole('alert')).toHaveTextContent('Unable to load hosts.');
  });

  test('shows loading while the hosts are still loading', () => {
    useHosts.mockReturnValue(
      hostsState({ hosts: [], selectedHostId: null, loading: true })
    );

    render(<Anomalies />);

    expect(screen.getByText('Loading...')).toBeInTheDocument();
  });

  test('shows loading, then the anomaly rows', async () => {
    apiGet.mockResolvedValue({ data: [anomaly()] });

    render(<Anomalies />);

    expect(screen.getByText('Loading...')).toBeInTheDocument();
    expect(await screen.findByText('cpu usage')).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith('/anomalies', { params: { host_id: 1 } });
    expect(screen.getByText('92.4')).toBeInTheDocument();
    expect(screen.getByText('7.6σ')).toBeInTheDocument();
  });

  test('shows the empty message when the host has no anomalies', async () => {
    render(<Anomalies />);

    expect(await screen.findByText(/No anomalies detected for this host/i)).toBeInTheDocument();
  });

  test('shows an error state with a retry button when the request fails', async () => {
    apiGet.mockRejectedValueOnce({ response: { data: { error: 'Failed to fetch anomalies' } } });
    apiGet.mockResolvedValueOnce({ data: [anomaly()] });

    render(<Anomalies />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to fetch anomalies');
    expect(screen.queryByText(/No anomalies detected/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('cpu usage')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('falls back to a generic message when the error has no response body', async () => {
    apiGet.mockRejectedValue(new Error('Network Error'));

    render(<Anomalies />);

    expect(await screen.findByRole('alert')).toHaveTextContent(/Unable to load anomalies/i);
  });

  test('clears the previous host rows while the next host loads', async () => {
    apiGet.mockResolvedValueOnce({ data: [anomaly({ metric_name: 'memory_usage' })] });

    const { rerender } = render(<Anomalies />);

    expect(await screen.findByText('memory usage')).toBeInTheDocument();

    let resolveSecond;
    apiGet.mockReturnValueOnce(new Promise((resolve) => { resolveSecond = resolve; }));
    useHosts.mockReturnValue(hostsState({ selectedHostId: 2 }));

    rerender(<Anomalies />);

    await waitFor(() => {
      expect(screen.queryByText('memory usage')).not.toBeInTheDocument();
    });
    expect(screen.getByText('Loading...')).toBeInTheDocument();
    expect(apiGet).toHaveBeenLastCalledWith('/anomalies', { params: { host_id: 2 } });

    resolveSecond({ data: [anomaly({ id: 11, metric_name: 'disk_usage' })] });

    expect(await screen.findByText('disk usage')).toBeInTheDocument();
  });

  test('ignores a late response for a host that is no longer selected', async () => {
    let resolveFirst;
    apiGet.mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }));
    apiGet.mockResolvedValueOnce({ data: [anomaly({ id: 12, metric_name: 'disk_usage' })] });

    const { rerender } = render(<Anomalies />);

    useHosts.mockReturnValue(hostsState({ selectedHostId: 2 }));
    rerender(<Anomalies />);

    expect(await screen.findByText('disk usage')).toBeInTheDocument();

    resolveFirst({ data: [anomaly({ id: 13, metric_name: 'swap_usage' })] });
    await Promise.resolve();

    expect(screen.queryByText('swap usage')).not.toBeInTheDocument();
    expect(screen.getByText('disk usage')).toBeInTheDocument();
  });

  test('keeps the rows and shows a banner when a background refresh fails', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });

    try {
      apiGet.mockResolvedValueOnce({ data: [anomaly()] });
      apiGet.mockRejectedValueOnce(new Error('Network Error'));

      render(<Anomalies />);

      expect(await screen.findByText('cpu usage')).toBeInTheDocument();

      await vi.advanceTimersByTimeAsync(10000);

      expect(await screen.findByRole('alert')).toHaveTextContent(/Could not refresh anomalies/i);
      expect(screen.getByText('cpu usage')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
