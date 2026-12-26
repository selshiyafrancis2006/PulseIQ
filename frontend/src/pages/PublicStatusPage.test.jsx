import { afterEach, expect, test, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import PublicStatusPage from './PublicStatusPage';

afterEach(() => vi.unstubAllGlobals());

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
