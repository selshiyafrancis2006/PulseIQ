import { afterEach, expect, test, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import PublicStatusPage from './PublicStatusPage';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('shows Under maintenance and lists the windows', async () => {
  const data = {
    title: 'Status',
    overall_status: 'MAINTENANCE',
    monitors: [{ id: 1, name: 'api', status: 'MAINTENANCE', checked_at: null }],
    maintenance: {
      active: [{ starts_at: '2026-11-01T10:00:00Z', ends_at: '2026-11-01T11:00:00Z', monitors: ['api'] }],
      upcoming: [{ starts_at: '2026-11-08T10:00:00Z', ends_at: '2026-11-08T11:00:00Z', monitors: ['api'] }],
    },
  };
  vi.stubGlobal('fetch', vi.fn(async (url) => ({
    ok: true,
    json: async () => (url.endsWith('/incidents') ? { incidents: [] } : data),
  })));

  render(
    <MemoryRouter initialEntries={['/status/abc']}>
      <Routes>
        <Route path="/status/:slug" element={<PublicStatusPage />} />
      </Routes>
    </MemoryRouter>
  );

  expect(await screen.findByText('Some systems are under maintenance')).toBeInTheDocument();
  expect(screen.getByText('Under maintenance')).toBeInTheDocument();
  expect(screen.getByText('In progress')).toBeInTheDocument();
  expect(screen.getByText('Upcoming')).toBeInTheDocument();
});

const page = {
  title: 'Status',
  overall_status: 'PARTIAL_OUTAGE',
  monitors: [{ id: 1, name: 'api', status: 'DOWN', checked_at: null }],
};
const history = {
  history_days: 14,
  incidents: [{ id: 7, title: 'Slow API', impact: 'major', status: 'identified', updates: [] }],
};
const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });

async function renderWithFakeTimers(fetchMock) {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fetchMock);
  render(
    <MemoryRouter initialEntries={['/status/abc']}>
      <Routes>
        <Route path="/status/:slug" element={<PublicStatusPage />} />
      </Routes>
    </MemoryRouter>
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
}

const nextRefresh = () => act(() => vi.advanceTimersByTimeAsync(30000));

test('keeps the last data when a refresh fails, then recovers', async () => {
  let failing = false;
  await renderWithFakeTimers(vi.fn(async (url) => {
    if (failing) throw new TypeError('network down');
    return reply(200, url.endsWith('/incidents') ? history : page);
  }));

  expect(screen.getByText('Partial outage')).toBeInTheDocument();
  expect(screen.getByText('Active incidents')).toBeInTheDocument();

  failing = true;
  await nextRefresh();
  expect(screen.getByText(/Couldn't update/)).toBeInTheDocument();
  expect(screen.getByText('Slow API')).toBeInTheDocument();
  expect(screen.getByText('api')).toBeInTheDocument();

  failing = false;
  await nextRefresh();
  expect(screen.queryByText(/Couldn't update/)).not.toBeInTheDocument();
});

test('keeps incidents when only their refresh fails', async () => {
  let failing = false;
  await renderWithFakeTimers(vi.fn(async (url) => {
    if (!url.endsWith('/incidents')) return reply(200, page);
    return failing ? reply(500, {}) : reply(200, history);
  }));

  failing = true;
  await nextRefresh();
  expect(screen.getByText(/Couldn't update/)).toBeInTheDocument();
  expect(screen.getByText('Slow API')).toBeInTheDocument();
});

test('removes the page once it is unpublished', async () => {
  let gone = false;
  await renderWithFakeTimers(vi.fn(async (url) => {
    if (gone) return reply(404, { message: 'Status page not found' });
    return reply(200, url.endsWith('/incidents') ? history : page);
  }));

  gone = true;
  await nextRefresh();
  expect(screen.getByText('Status page unavailable')).toBeInTheDocument();
  expect(screen.queryByText('Slow API')).not.toBeInTheDocument();
});
