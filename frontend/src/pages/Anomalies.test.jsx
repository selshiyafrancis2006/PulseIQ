import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Anomalies from './Anomalies';

const { apiGet, apiPatch, apiPost, apiDelete, useHosts } = vi.hoisted(() => ({
  apiDelete: vi.fn(),
  apiGet: vi.fn(),
  apiPatch: vi.fn(),
  apiPost: vi.fn(),
  useHosts: vi.fn(),
}));

vi.mock('../services/api', () => ({
  default: { get: apiGet, patch: apiPatch, post: apiPost, delete: apiDelete },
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

const detectionState = (overrides = {}) => ({
  warmup_samples: 24,
  fast_path: { enabled: true, consecutive_buckets: 3 },
  metrics: [
    { metric_name: 'cpu_usage', state: 'active', seasonality: 'hour_of_week', samples: 120, baseline_updated_at: null },
    { metric_name: 'swap_usage', state: 'warming_up', seasonality: null, samples: 14, baseline_updated_at: null },
    { metric_name: 'load_avg', state: 'collecting', seasonality: null, samples: 0, baseline_updated_at: null },
  ],
  ...overrides,
});

// Routes api.get by URL so the order of the two requests does not matter.
// `anomalies` and `status` can each be a value, an Error (rejects), or a
// function returning either, so a test can change the answer per call.
const mockApi = ({ anomalies = [], status = detectionState(), mutes = [] } = {}) => {
  apiGet.mockImplementation((url) => {
    const source = url === '/anomalies/status'
      ? status
      : url === '/anomalies/mutes' ? mutes : anomalies;
    const value = typeof source === 'function' ? source() : source;

    if (value instanceof Error || (value && value.reject)) {
      return Promise.reject(value.reject || value);
    }

    return Promise.resolve({ data: value });
  });
};

describe('Anomalies page', () => {
  let errorSpy;

  beforeEach(() => {
    vi.clearAllMocks();
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    useHosts.mockReturnValue(hostsState());
    mockApi();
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
    mockApi({ anomalies: [anomaly()] });

    render(<Anomalies />);

    expect(screen.getByText('Loading...')).toBeInTheDocument();
    expect(await screen.findByText('cpu usage')).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith('/anomalies', { params: { host_id: 1 } });
    expect(apiGet).toHaveBeenCalledWith('/anomalies/status', { params: { host_id: 1 } });
    expect(screen.getByText('92.4')).toBeInTheDocument();
    expect(screen.getByText('7.6σ')).toBeInTheDocument();
  });

  test('shows the empty message when the host has no anomalies', async () => {
    render(<Anomalies />);

    expect(await screen.findByText(/No anomalies detected for this host/i)).toBeInTheDocument();
    expect(screen.getByText(/at least\s+24 hours of history/i)).toBeInTheDocument();
  });

  test('shows an error state with a retry button when the request fails', async () => {
    let calls = 0;
    mockApi({
      anomalies: () => {
        calls += 1;
        return calls === 1
          ? { reject: { response: { data: { error: 'Failed to fetch anomalies' } } } }
          : [anomaly()];
      },
    });

    render(<Anomalies />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to fetch anomalies');
    expect(screen.queryByText(/No anomalies detected/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('cpu usage')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('falls back to a generic message when the error has no response body', async () => {
    mockApi({ anomalies: new Error('Network Error') });

    render(<Anomalies />);

    expect(await screen.findByRole('alert')).toHaveTextContent(/Unable to load anomalies/i);
  });

  test('clears the previous host rows while the next host loads', async () => {
    mockApi({ anomalies: [anomaly({ metric_name: 'memory_usage' })] });

    const { rerender } = render(<Anomalies />);

    expect(await screen.findByText('memory usage')).toBeInTheDocument();

    let resolveSecond;
    apiGet.mockImplementation((url) => {
      if (url === '/anomalies/status') return Promise.resolve({ data: detectionState() });
      if (url === '/anomalies/mutes') return Promise.resolve({ data: [] });
      return new Promise((resolve) => { resolveSecond = resolve; });
    });
    useHosts.mockReturnValue(hostsState({ selectedHostId: 2 }));

    rerender(<Anomalies />);

    await waitFor(() => {
      expect(screen.queryByText('memory usage')).not.toBeInTheDocument();
    });
    expect(screen.getByText('Loading...')).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith('/anomalies', { params: { host_id: 2 } });

    resolveSecond({ data: [anomaly({ id: 11, metric_name: 'disk_usage' })] });

    expect(await screen.findByText('disk usage')).toBeInTheDocument();
  });

  test('ignores a late response for a host that is no longer selected', async () => {
    let resolveFirst;
    let anomalyRequests = 0;

    apiGet.mockImplementation((url) => {
      if (url === '/anomalies/status') return Promise.resolve({ data: detectionState() });
      if (url === '/anomalies/mutes') return Promise.resolve({ data: [] });

      anomalyRequests += 1;

      if (anomalyRequests === 1) {
        return new Promise((resolve) => { resolveFirst = resolve; });
      }

      return Promise.resolve({ data: [anomaly({ id: 12, metric_name: 'disk_usage' })] });
    });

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
      let calls = 0;
      mockApi({
        anomalies: () => {
          calls += 1;
          return calls === 1 ? [anomaly()] : new Error('Network Error');
        },
      });

      render(<Anomalies />);

      expect(await screen.findByText('cpu usage')).toBeInTheDocument();

      await vi.advanceTimersByTimeAsync(10000);

      expect(await screen.findByRole('alert')).toHaveTextContent(/Could not refresh anomalies/i);
      expect(screen.getByText('cpu usage')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  describe('what each row shows', () => {
    test('shows the persisted severity, not a score cut-off', async () => {
      // 5.4σ is critical on the backend (threshold 5) but below the old 6σ cut-off.
      mockApi({
        anomalies: [
          anomaly({ id: 1, severity: 'critical', deviation_score: 5.4 }),
          anomaly({ id: 2, severity: 'warning', deviation_score: 6.5, metric_name: 'memory_usage' }),
        ],
      });

      render(<Anomalies />);

      await screen.findByText('cpu usage');

      expect(screen.getByText('Critical')).toBeInTheDocument();
      expect(screen.getByText('Warning')).toBeInTheDocument();
      expect(screen.getByText('5.4σ').className).toContain('text-red-400');
      expect(screen.getByText('6.5σ').className).toContain('text-yellow-400');
    });

    test('falls back to a 5σ cut-off when a row has no severity', async () => {
      mockApi({ anomalies: [anomaly({ deviation_score: 5.2 })] });

      render(<Anomalies />);

      await screen.findByText('cpu usage');

      expect(screen.getByText('Critical')).toBeInTheDocument();
    });

    test('shows whether it came from the fast path or the hourly rollup', async () => {
      mockApi({
        anomalies: [
          anomaly({ id: 1, source: 'fast' }),
          anomaly({ id: 2, source: 'hourly', metric_name: 'memory_usage' }),
        ],
      });

      render(<Anomalies />);

      await screen.findByText('cpu usage');

      expect(screen.getByText('Fast')).toBeInTheDocument();
      expect(screen.getByText('Hourly')).toBeInTheDocument();
    });

    test('shows how long an incident lasted', async () => {
      mockApi({
        anomalies: [
          anomaly({
            bucket_start: '2026-11-23T10:00:00.000Z',
            ended_at: '2026-11-23T13:30:00.000Z',
          }),
        ],
      });

      render(<Anomalies />);

      expect(await screen.findByText('Lasted 3h 30m')).toBeInTheDocument();
    });

    test('shows service and route for APM anomalies and the metric label and unit', async () => {
      mockApi({
        anomalies: [
          anomaly({
            metric_name: 'apm_p95_ms',
            metric_label: 'p95 latency',
            unit: 'ms',
            service_name: 'checkout',
            route: 'GET /api/cart',
            value: 1840,
          }),
        ],
      });

      render(<Anomalies />);

      expect(await screen.findByText('p95 latency')).toBeInTheDocument();
      expect(screen.getByText('service checkout · route GET /api/cart')).toBeInTheDocument();
      expect(screen.getByText('ms')).toBeInTheDocument();
    });

    test('marks a drop below the baseline', async () => {
      mockApi({
        anomalies: [anomaly({ metric_name: 'network_in', value: 2, baseline_mean: 800, deviation_score: -9.1 })],
      });

      render(<Anomalies />);

      await screen.findByText('network in');

      expect(screen.getByRole('img', { name: 'below baseline' })).toBeInTheDocument();
    });
  });

  describe('detection status', () => {
    test('shows per-metric detection state and the fast path setting', async () => {
      render(<Anomalies />);

      expect(await screen.findByText('cpu usage: active')).toBeInTheDocument();
      expect(screen.getByText('swap usage: warming up')).toBeInTheDocument();
      expect(screen.getByText('load avg: collecting data')).toBeInTheDocument();
      expect(screen.getByText(/Fast path: on \(3 consecutive 5-minute buckets\)/)).toBeInTheDocument();
    });

    test('still shows the anomalies when the detection status cannot be loaded', async () => {
      mockApi({ anomalies: [anomaly()], status: new Error('boom') });

      render(<Anomalies />);

      expect(await screen.findByText('cpu usage')).toBeInTheDocument();
      expect(screen.queryByText(/Detection status/i)).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  describe('changing the status', () => {
    test('sends the new status and updates the row', async () => {
      mockApi({ anomalies: [anomaly({ status: 'open' })] });
      apiPatch.mockResolvedValue({
        data: { id: 10, status: 'acknowledged', status_updated_at: '2026-11-23T11:00:00.000Z' },
      });

      render(<Anomalies />);

      const select = await screen.findByLabelText('Status of cpu usage anomaly 10');
      expect(select).toHaveValue('open');

      fireEvent.change(select, { target: { value: 'acknowledged' } });

      await waitFor(() => {
        expect(apiPatch).toHaveBeenCalledWith('/anomalies/10/status', { status: 'acknowledged' });
      });
      await waitFor(() => {
        expect(screen.getByLabelText('Status of cpu usage anomaly 10')).toHaveValue('acknowledged');
      });
    });

    test('keeps the old status and shows the error when the update fails', async () => {
      mockApi({ anomalies: [anomaly({ status: 'open' })] });
      apiPatch.mockRejectedValue({ response: { data: { error: 'Anomaly not found' } } });

      render(<Anomalies />);

      const select = await screen.findByLabelText('Status of cpu usage anomaly 10');

      fireEvent.change(select, { target: { value: 'expected' } });

      expect(await screen.findByRole('alert')).toHaveTextContent('Anomaly not found');
      expect(screen.getByLabelText('Status of cpu usage anomaly 10')).toHaveValue('open');
      expect(screen.getByLabelText('Status of cpu usage anomaly 10')).not.toBeDisabled();
    });

    test('does not send a request when the status is unchanged', async () => {
      mockApi({ anomalies: [anomaly({ status: 'expected' })] });

      render(<Anomalies />);

      const select = await screen.findByLabelText('Status of cpu usage anomaly 10');

      fireEvent.change(select, { target: { value: 'expected' } });

      expect(apiPatch).not.toHaveBeenCalled();
    });
  });

  describe('muting', () => {
    test('mutes a host metric series for the chosen duration', async () => {
      mockApi({ anomalies: [anomaly()] });
      apiPost.mockResolvedValue({
        data: { host_id: 1, metric_name: 'cpu_usage', muted_until: '2026-11-24T10:00:00.000Z' },
      });

      render(<Anomalies />);

      const select = await screen.findByLabelText('Mute cpu usage for anomaly 10');

      fireEvent.change(select, { target: { value: '1440' } });

      await waitFor(() => {
        expect(apiPost).toHaveBeenCalledWith('/anomalies/mute', {
          host_id: 1,
          metric_name: 'cpu_usage',
          service_name: undefined,
          route: undefined,
          duration_minutes: 1440,
        });
      });

      expect(await screen.findByRole('status')).toHaveTextContent(/Muted cpu usage until/);
    });

    test('includes service and route when muting an APM series', async () => {
      mockApi({
        anomalies: [
          anomaly({
            metric_name: 'apm_p95_ms',
            metric_label: 'p95 latency',
            service_name: 'checkout',
            route: 'GET /api/cart',
          }),
        ],
      });
      apiPost.mockResolvedValue({ data: { muted_until: '2026-11-23T11:00:00.000Z' } });

      render(<Anomalies />);

      const select = await screen.findByLabelText('Mute p95 latency for anomaly 10');

      fireEvent.change(select, { target: { value: '60' } });

      await waitFor(() => {
        expect(apiPost).toHaveBeenCalledWith('/anomalies/mute', expect.objectContaining({
          metric_name: 'apm_p95_ms',
          service_name: 'checkout',
          route: 'GET /api/cart',
          duration_minutes: 60,
        }));
      });
    });

    test('shows the error when muting fails', async () => {
      mockApi({ anomalies: [anomaly()] });
      apiPost.mockRejectedValue({ response: { data: { error: 'Host not found' } } });

      render(<Anomalies />);

      const select = await screen.findByLabelText('Mute cpu usage for anomaly 10');

      fireEvent.change(select, { target: { value: '60' } });

      const alert = await screen.findByRole('alert');
      expect(within(alert).getByText('Host not found')).toBeInTheDocument();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });
  });

  describe('filters and paging', () => {
    const page = (start, count) => Array.from(
      { length: count },
      (_, index) => anomaly({ id: start + index })
    );

    test('sends the chosen filters and says when nothing matches', async () => {
      render(<Anomalies />);

      await screen.findByText(/No anomalies detected for this host/i);

      fireEvent.change(screen.getByLabelText('Filter by metric'), { target: { value: 'cpu_usage' } });
      fireEvent.change(screen.getByLabelText('Filter by severity'), { target: { value: 'critical' } });
      fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'open' } });
      fireEvent.change(screen.getByLabelText('Detected from'), { target: { value: '2026-11-23' } });

      await waitFor(() => {
        expect(apiGet).toHaveBeenCalledWith('/anomalies', {
          params: {
            host_id: 1,
            metric_name: 'cpu_usage',
            severity: 'critical',
            status: 'open',
            from: new Date('2026-11-23T00:00:00.000').toISOString(),
          },
        });
      });
      expect(await screen.findByText('No anomalies match these filters.')).toBeInTheDocument();
    });

    test('loads the next page on request', async () => {
      apiGet.mockImplementation((url, { params }) => {
        if (url === '/anomalies/status') return Promise.resolve({ data: detectionState() });
        if (url === '/anomalies/mutes') return Promise.resolve({ data: [] });
        return Promise.resolve({ data: params.limit ? page(1, 60) : page(1, 50) });
      });

      render(<Anomalies />);

      fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));

      await waitFor(() => {
        expect(screen.getAllByLabelText(/^Status of cpu usage anomaly/)).toHaveLength(60);
      });
      expect(apiGet).toHaveBeenCalledWith('/anomalies', {
        params: { host_id: 1, limit: 100, offset: 0 },
      });
      expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
    });
  });

  describe('active mutes', () => {
    const mute = {
      id: 5,
      host_id: 1,
      metric_name: 'cpu_usage',
      service_name: '',
      route: '',
      muted_until: '2026-11-24T10:00:00.000Z',
    };

    test('lists a mute and cancels it', async () => {
      let active = [mute];
      mockApi({ mutes: () => active });
      apiDelete.mockImplementation(() => {
        active = [];
        return Promise.resolve({ data: {} });
      });

      render(<Anomalies />);

      fireEvent.click(await screen.findByRole('button', { name: 'Cancel mute for CPU Usage' }));

      expect(apiDelete).toHaveBeenCalledWith('/anomalies/mutes/5');
      expect(await screen.findByRole('status')).toHaveTextContent('Mute cancelled.');
      expect(screen.queryByRole('region', { name: 'Active mutes' })).not.toBeInTheDocument();
    });

    test('keeps the mute and shows the error when cancelling fails', async () => {
      mockApi({ mutes: [mute] });
      apiDelete.mockRejectedValue({ response: { data: { error: 'Anomaly mute not found' } } });

      render(<Anomalies />);

      fireEvent.click(await screen.findByRole('button', { name: 'Cancel mute for CPU Usage' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('Anomaly mute not found');
      expect(screen.getByRole('button', { name: 'Cancel mute for CPU Usage' })).toBeInTheDocument();
    });
  });
});
