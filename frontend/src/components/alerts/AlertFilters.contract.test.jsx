import { beforeEach, describe, expect, test, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';

vi.mock('../../utils/apiFetch', () => ({ apiFetch: vi.fn() }));

import { apiFetch } from '../../utils/apiFetch';
import { fetchAlertHistory } from '../../services/alertHistory.service';
import HISTORY_FILTERS from '../../config/historyFilters';
import AlertFilters from './AlertFilters';

// The backend validates against the same list (see
// backend/tests/alertHistory.tier4.integration.test.js), so these tests fail
// when the page offers a value, or sends a name, that the API does not take.
const emptyFilters = {
  severity: '', host: '', metric: '', status: '', kind: '', rule: '',
  acknowledgement: '', range: 'all', from: '', to: '', sort: 'newest',
};

describe('history filter contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiFetch.mockResolvedValue({ ok: true, json: async () => ({ alerts: [] }) });
  });

  test.each([
    ['Status', 'status'],
    ['Kind', 'kind'],
    ['Acknowledgement', 'acknowledgement'],
    ['Time range', 'range'],
    ['Sort by', 'sort'],
  ])('the %s menu offers exactly the accepted values', (label, name) => {
    render(<AlertFilters filters={emptyFilters} setFilter={() => {}} />);

    const values = within(screen.getByRole('combobox', { name: label }))
      .getAllByRole('option')
      .map((option) => option.getAttribute('value'))
      .filter(Boolean);

    expect(values).toEqual(HISTORY_FILTERS[name]);
  });

  test('has a button for every accepted severity', () => {
    render(<AlertFilters filters={emptyFilters} setFilter={() => {}} />);

    const buttons = within(screen.getByRole('group', { name: 'Severity' })).getAllByRole('button');

    expect(buttons.map((button) => button.textContent.trim()))
      .toEqual(['all', ...HISTORY_FILTERS.severity]);
  });

  test.each(['severity', 'status', 'kind', 'acknowledgement', 'range', 'sort'])(
    'sends %s under the name the API reads',
    async (name) => {
      const value = HISTORY_FILTERS[name][1];

      await fetchAlertHistory({ [name]: value });

      const url = new URL(apiFetch.mock.calls[0][0], 'http://localhost');
      expect(url.searchParams.get(name)).toBe(value);
    }
  );
});
