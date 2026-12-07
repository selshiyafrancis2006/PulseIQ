import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import AlertCard from './AlertCard';

const offline = {
  id: 1,
  metric_name: 'host_offline',
  severity: 'Critical',
  host_name: 'db-primary',
  timestamp: '2026-12-07T10:00:00Z',
  resolved_at: null,
};

describe('AlertCard history details', () => {
  it('shows the host and that it is still offline', () => {
    render(<AlertCard alert={offline} />);

    expect(screen.getByText('db-primary')).toBeInTheDocument();
    expect(screen.getByText('Still offline')).toBeInTheDocument();
  });

  it('shows the recovery on the offline card itself', () => {
    render(
      <AlertCard alert={{ ...offline, resolved_at: '2026-12-07T10:05:00Z' }} />
    );

    expect(screen.getByText(/Back online/)).toBeInTheDocument();
  });

  it('shows who acknowledged the alert', () => {
    render(
      <AlertCard
        alert={{
          ...offline,
          acknowledged_at: '2026-12-07T10:01:00Z',
          acknowledged_by_email: 'ops@test.dev',
        }}
      />
    );

    expect(screen.getByText(/Acknowledged by ops@test\.dev/)).toBeInTheDocument();
  });
  it('shows when a warning was escalated', () => {
    render(
      <AlertCard alert={{ ...offline, escalated_at: '2026-12-07T10:20:00Z' }} />
    );

    expect(screen.getByText(/escalated to critical/)).toBeInTheDocument();
  });
});
