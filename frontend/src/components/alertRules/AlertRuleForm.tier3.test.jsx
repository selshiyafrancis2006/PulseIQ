import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import AlertRuleForm from './AlertRuleForm';
import { previewAlertRule } from '../../services/alert.service';

vi.mock('../../services/alert.service', () => ({
  previewAlertRule: vi.fn(),
}));

vi.mock('recharts', async () => {
  const React = await import('react');
  const passthrough = ({ children }) => React.createElement('div', null, children);
  return {
    ResponsiveContainer: passthrough,
    LineChart: passthrough,
    Line: () => null,
    XAxis: () => null,
    YAxis: () => null,
    CartesianGrid: () => null,
    Tooltip: () => null,
    ReferenceLine: () => null,
    ReferenceArea: () => null,
  };
});

const channels = [
  { id: 7, name: 'Ops Slack', type: 'slack' },
  { id: 9, name: 'On-call email', type: 'email' },
];

function submit() {
  fireEvent.submit(screen.getByRole('button', { name: 'Create Rule' }).closest('form'));
}

const field = (label) => screen.getByLabelText(label);

beforeEach(() => {
  previewAlertRule.mockReset();
});

describe('AlertRuleForm tier 3 settings', () => {
  it('sends warning, critical and recovery thresholds', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<AlertRuleForm onSave={onSave} onCancel={vi.fn()} />);

    fireEvent.change(field(/Critical threshold/), { target: { value: '95' } });
    fireEvent.change(field(/Recovery threshold/), { target: { value: '70' } });
    submit();

    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0]).toMatchObject({
      threshold: 80,
      critical_threshold: 95,
      recovery_threshold: 70,
      severity: 'warning',
    });
  });

  it('rejects levels on the wrong side of the warning threshold', async () => {
    const onSave = vi.fn();
    render(<AlertRuleForm onSave={onSave} onCancel={vi.fn()} />);

    fireEvent.change(field(/Critical threshold/), { target: { value: '70' } });
    submit();
    expect(await screen.findByRole('alert')).toHaveTextContent(/critical threshold must be higher/i);

    fireEvent.change(field(/Critical threshold/), { target: { value: '' } });
    fireEvent.change(field(/Recovery threshold/), { target: { value: '85' } });
    submit();
    expect(await screen.findByRole('alert')).toHaveTextContent(/recovery threshold must be lower/i);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('turns minutes into duration_seconds', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<AlertRuleForm onSave={onSave} onCancel={vi.fn()} />);

    fireEvent.change(field(/Condition must hold for/), { target: { value: 'time' } });
    fireEvent.change(field('Minutes'), { target: { value: '5' } });
    submit();

    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0].duration_seconds).toBe(300);
  });

  it('routes to selected channels and requires at least one', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<AlertRuleForm channels={channels} onSave={onSave} onCancel={vi.fn()} />);

    fireEvent.change(field(/Send to/), { target: { value: 'SELECTED' } });
    submit();
    expect(await screen.findByRole('alert')).toHaveTextContent(/at least one notification channel/i);

    fireEvent.click(screen.getByLabelText(/On-call email/));
    fireEvent.change(field(/Remind me/), { target: { value: '30' } });
    submit();

    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0]).toMatchObject({
      notification_routing: 'SELECTED',
      channel_ids: [9],
      renotify_minutes: 30,
    });
  });

  it('sends the no-data limit', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<AlertRuleForm onSave={onSave} onCancel={vi.fn()} />);

    fireEvent.click(screen.getByLabelText(/sends no data/i));
    fireEvent.change(screen.getByLabelText('No-data minutes'), { target: { value: '15' } });
    submit();

    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0].no_data_minutes).toBe(15);
  });

  it('clears settings on an existing rule by sending null', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const rule = {
      id: 1, metric_name: 'cpu_usage', operator: '>', threshold: 80, duration: 1,
      severity: 'warning', is_active: true, host_id: null,
      critical_threshold: 90, recovery_threshold: 70, renotify_minutes: 15,
      notification_routing: 'SELECTED', channel_ids: [7],
    };
    render(<AlertRuleForm rule={rule} channels={channels} onSave={onSave} onCancel={vi.fn()} />);

    fireEvent.change(field(/Critical threshold/), { target: { value: '' } });
    fireEvent.change(field(/Recovery threshold/), { target: { value: '' } });
    fireEvent.change(field(/Remind me/), { target: { value: '' } });
    fireEvent.change(field(/Send to/), { target: { value: 'ALL' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Save Changes' }).closest('form'));

    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0]).toMatchObject({
      critical_threshold: null,
      recovery_threshold: null,
      renotify_minutes: null,
      notification_routing: 'ALL',
    });
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('channel_ids');
  });

  it('previews with only the fields that decide when the rule fires', async () => {
    previewAlertRule.mockResolvedValue({
      metric_name: 'cpu_usage', unit: '%', hours: 24,
      from: '2026-12-06T00:00:00Z', to: '2026-12-07T00:00:00Z',
      thresholds: { operator: '>', warning: 80, critical: 95, recovery: null },
      total_fires: 3, critical_fires: 1, samples: 100, host_count: 1,
      truncated_hosts: false,
      hosts: [{ host_id: 1, host_name: 'web', fires: 3, critical_fires: 1, samples: 100 }],
      chart: { host_id: 1, host_name: 'web', points: [{ t: 1765000000000, v: 50 }], firings: [] },
    });

    render(<AlertRuleForm onSave={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.change(field(/Critical threshold/), { target: { value: '95' } });
    fireEvent.click(screen.getByRole('button', { name: /Preview last 24h/ }));

    expect(await screen.findByTestId('preview-summary')).toHaveTextContent(
      'Would have fired 3 times in the last 24 hours (1 critical).'
    );

    const sent = previewAlertRule.mock.calls[0][0];
    expect(sent).toMatchObject({ metric_name: 'cpu_usage', critical_threshold: 95, hours: 24 });
    expect(sent).not.toHaveProperty('is_active');
    expect(sent).not.toHaveProperty('notification_routing');
  });

  it('shows a preview error without crashing', async () => {
    previewAlertRule.mockRejectedValue(new Error('Too many previews. Please retry later.'));
    render(<AlertRuleForm onSave={vi.fn()} onCancel={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /Preview last 24h/ }));

    expect(await screen.findByText('Too many previews. Please retry later.')).toBeInTheDocument();
  });
});
