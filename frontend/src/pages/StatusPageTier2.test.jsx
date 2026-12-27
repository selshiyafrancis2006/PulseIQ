import { afterEach, expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import PublicStatusPage from './PublicStatusPage';
import StatusPageHistory from './StatusPageHistory';
import StatusPageIncidents from '../components/StatusPageIncidents';
import StatusPageServices from '../components/StatusPageServices';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const reply = (body) => ({ ok: true, status: 200, json: async () => body });

const renderAt = (path, route, element) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes><Route path={route} element={element} /></Routes>
  </MemoryRouter>
);

test('preview shows groups and uptime and says the page is unpublished', async () => {
  const fetchMock = vi.fn(async () => reply({
    title: 'Status',
    is_public: false,
    overall_status: 'OPERATIONAL',
    monitors: [{
      id: 1, name: 'Website', group: 'Front end', status: 'UP', checked_at: null,
      uptime: { from: '2026-10-01', percent: 99.95, days: [null, 100, 99.9] },
    }],
    incidents: [],
  }));
  vi.stubGlobal('fetch', fetchMock);
  renderAt('/preview', '/preview', <PublicStatusPage preview />);

  expect(await screen.findByText('Front end')).toBeInTheDocument();
  expect(screen.getByRole('img', { name: /Website: 99.95% uptime/ })).toBeInTheDocument();
  expect(screen.getByText(/not published yet/)).toBeInTheDocument();
  expect(screen.queryByText('View incident history')).not.toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0][0]).toMatch(/\/api\/status-pages\/preview$/);
});

test('history groups incidents by date and moves between pages', async () => {
  const fetchMock = vi.fn(async (url) => {
    const page = Number(new URL(url, 'http://x').searchParams.get('page'));
    return reply({
      title: 'Acme',
      page,
      total_pages: 2,
      incidents: [{
        id: page, title: `Incident ${page}`, impact: 'minor', status: 'resolved',
        resolved_at: '2026-12-01T12:00:00Z', updates: [],
      }],
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  renderAt('/status/acme/history', '/status/:slug/history', <StatusPageHistory />);

  expect(await screen.findByText('Incident 1')).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('2026');
  fireEvent.click(screen.getByRole('button', { name: 'Older' }));
  expect(await screen.findByText('Incident 2')).toBeInTheDocument();
});

test('deletes an incident only after confirmation', async () => {
  const incident = {
    id: 7, title: 'Slow API', impact: 'minor', status: 'investigating', affected_monitors: [],
    updates: [{ id: 1, status: 'investigating', message: 'Looking', created_at: '2026-12-01T12:00:00Z' }],
  };
  const fetchMock = vi.fn(async () => reply({ incidents: [incident] }));
  vi.stubGlobal('fetch', fetchMock);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  render(<StatusPageIncidents />);

  const button = await screen.findByRole('button', { name: 'Delete incident Slow API' });
  fireEvent.click(button);
  expect(fetchMock).toHaveBeenCalledTimes(1);

  confirm.mockReturnValue(true);
  fireEvent.click(button);
  expect(await screen.findByText('Incident deleted.')).toBeInTheDocument();
  expect(fetchMock.mock.calls[1][0]).toMatch(/incidents\/7$/);
  expect(fetchMock.mock.calls[1][1].method).toBe('DELETE');
});

test('reorders services', () => {
  const onChange = vi.fn();
  const selected = [
    { id: 1, display_name: '', group_name: '' },
    { id: 2, display_name: '', group_name: '' },
  ];
  render(
    <MemoryRouter>
      <StatusPageServices
        monitors={[{ id: 1, name: 'api' }, { id: 2, name: 'web' }]}
        selected={selected}
        onChange={onChange}
      />
    </MemoryRouter>
  );

  fireEvent.click(screen.getByRole('button', { name: 'Move web up' }));
  expect(onChange).toHaveBeenCalledWith([selected[1], selected[0]]);
});
