import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../utils/apiFetch', () => ({ apiFetch: vi.fn() }));

import { apiFetch } from '../utils/apiFetch';
import ApiTests from './ApiTests';

const EXISTING = {
  id: 7,
  name: 'Existing check',
  steps: [{ method: 'GET', url: 'https://example.com/health', assertions: { status: 200 } }],
  secret_names: [],
  warnings: [],
  schedule_enabled: true,
  interval_seconds: 300,
  notify_enabled: true,
  failure_threshold: 1,
  is_failing: true,
  updated_at: '2026-12-01T10:00:00Z',
};

const reply = (data, status = 200) => ({
  ok: status < 400,
  status,
  text: async () => JSON.stringify(data),
});

function mockApi() {
  apiFetch.mockImplementation(async (url, options = {}) => {
    const method = options.method || 'GET';

    if (url.includes('/trends')) {
      return reply({
        bucket: 'hour',
        total_runs: 4,
        pass_rate: 75,
        avg_duration_ms: 120,
        points: [{ start: '2026-12-01T10:00:00Z', total: 4, passed: 3, pass_rate: 75, avg_duration_ms: 120 }],
      });
    }
    if (url.includes('/runs')) return reply({ runs: [], next_cursor: null });
    if (method === 'GET') return reply([EXISTING]);
    return reply({ ...EXISTING, ...JSON.parse(options.body) }, method === 'POST' ? 201 : 200);
  });
}

const sent = (method) => apiFetch.mock.calls
  .filter(([, options]) => options?.method === method)
  .map(([url, options]) => ({ url, body: JSON.parse(options.body) }));

async function open() {
  render(<ApiTests />);
  await screen.findByDisplayValue('Existing check');
  return userEvent.setup();
}

beforeEach(() => {
  vi.clearAllMocks();
  mockApi();
});

describe('ApiTests page', () => {
  test('shows schedule state and trends', async () => {
    await open();

    expect(screen.getByText('Failing')).toBeInTheDocument();
    expect(await screen.findByText('75%')).toBeInTheDocument();
    expect(screen.getByLabelText('Run on a schedule')).toBeChecked();
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
  });

  test('"New test" stays blank and saving creates instead of overwriting', async () => {
    const user = await open();

    await user.click(screen.getByRole('button', { name: 'New test' }));
    await user.type(screen.getByPlaceholderText('e.g. Public API availability'), 'Second');
    await user.click(screen.getByRole('button', { name: 'Save test' }));

    await waitFor(() => expect(sent('POST')).toHaveLength(1));
    expect(sent('POST')[0].body).toMatchObject({ name: 'Second', schedule_enabled: false });
    expect(sent('PATCH')).toHaveLength(0);
  });

  test('edits made in the form are what gets saved', async () => {
    const user = await open();

    fireEvent.change(screen.getByLabelText('Step 1 URL'), {
      target: { value: 'https://example.com/ready' },
    });
    await user.click(screen.getByRole('button', { name: 'Add check' }));
    await user.selectOptions(screen.getByLabelText('Check 2 type'), 'max_response_time_ms');
    await user.type(screen.getByLabelText('Check 2 value'), '500');
    await user.selectOptions(screen.getByLabelText('Interval'), '3600');
    await user.click(screen.getByRole('button', { name: 'Save test' }));

    await waitFor(() => expect(sent('PATCH')).toHaveLength(1));
    expect(sent('PATCH')[0].body.interval_seconds).toBe(3600);
    expect(sent('PATCH')[0].body.steps[0]).toMatchObject({
      url: 'https://example.com/ready',
      assertions: { status: 200, max_response_time_ms: 500 },
    });
  });

  test('an incomplete form row blocks saving', async () => {
    const user = await open();

    await user.click(screen.getByRole('button', { name: 'Add check' }));
    await user.selectOptions(screen.getByLabelText('Check 2 type'), 'body');
    await user.click(screen.getByRole('button', { name: 'Save test' }));

    expect(screen.getAllByText(/enter a field path/).length).toBeGreaterThan(0);
    expect(sent('PATCH')).toHaveLength(0);
  });

  test('JSON mode and form mode show the same steps', async () => {
    const user = await open();

    await user.click(screen.getByRole('button', { name: 'JSON (advanced)' }));
    fireEvent.change(screen.getByLabelText('API test steps JSON'), {
      target: { value: '[{"method":"POST","url":"https://example.com/x"}]' },
    });
    await user.click(screen.getByRole('button', { name: 'Form' }));

    expect(screen.getByLabelText('Step 1 URL')).toHaveValue('https://example.com/x');
    expect(screen.getByLabelText('Step 1 method')).toHaveValue('POST');
  });
});
