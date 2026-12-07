import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import AlertCard from './AlertCard';

describe('AlertCard for a no-data alert', () => {
  it('explains that the metric went quiet instead of showing a threshold', () => {
    render(
      <AlertCard
        alert={{
          id: 1, kind: 'no_data', metric_name: 'swap_usage', severity: 'Warning',
          current_value: 32.5, threshold_value: 10, timestamp: '2026-12-07T10:00:00Z',
          resolved_at: null,
        }}
      />
    );

    expect(screen.getByText('No data received')).toBeInTheDocument();
    expect(screen.getByText(/nothing for 32.5 minutes \(limit: 10 minutes\)/)).toBeInTheDocument();
    expect(screen.queryByText('Current Value')).not.toBeInTheDocument();
  });
});
