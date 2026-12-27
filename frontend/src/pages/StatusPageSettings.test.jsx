import { afterEach, expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import StatusPageSettings from './StatusPageSettings';
import StatusEmailAction from './StatusEmailAction';
import StatusPageIncidents from '../components/StatusPageIncidents';
import SubscribeForm from '../components/SubscribeForm';
import { toSegments } from '../utils/chartSegments';
import { accentColours, contrast } from '../utils/accent';

afterEach(() => {
  vi.unstubAllGlobals();
});

const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

const PAGE = {
  id: 1, slug: 'acme', title: 'Acme', description: '', is_public: true,
  logo_url: null, accent_color: '#3366ff', support_url: null,
  show_response_times: false, allow_subscribers: false,
};

test('settings load and save the branding and visitor options', async () => {
  const fetchMock = vi.fn(async (url, options = {}) => {
    if (url.endsWith('/api/monitors/status')) return reply([]);
    if (url.endsWith('/incidents')) return reply({ incidents: [] });
    const saved = options.method === 'PUT' ? { ...PAGE, ...JSON.parse(options.body) } : PAGE;
    return reply({
      page: saved, monitors: [], monitor_ids: [], email_available: true, subscriber_count: 3,
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  render(<MemoryRouter><StatusPageSettings /></MemoryRouter>);

  expect(await screen.findByLabelText('Accent colour')).toHaveValue('#3366ff');
  expect(screen.getByText(/Confirmed subscribers: 3/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('checkbox', { name: /Show response time charts/ }));
  fireEvent.change(screen.getByLabelText('Support link'), { target: { value: 'mailto:a@b.co' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

  expect(await screen.findByText('Status page settings saved.')).toBeInTheDocument();
  const [, options] = fetchMock.mock.calls.find(([, o]) => o?.method === 'PUT');
  expect(JSON.parse(options.body)).toMatchObject({
    show_response_times: true, support_url: 'mailto:a@b.co', accent_color: '#3366ff',
  });
});

test('publishes an incident for the chosen service', async () => {
  const fetchMock = vi.fn(async (url, options = {}) =>
    reply(options.method === 'POST' ? {} : { incidents: [] }));
  vi.stubGlobal('fetch', fetchMock);
  render(<StatusPageIncidents monitors={[{ id: 4, name: 'API' }]} />);

  fireEvent.change(screen.getByLabelText('Incident title'), { target: { value: 'Slow' } });
  fireEvent.change(screen.getByLabelText('Initial announcement'), { target: { value: 'Looking' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'API' }));
  fireEvent.click(screen.getByRole('button', { name: 'Publish incident' }));

  expect(await screen.findByText('Incident announcement created.')).toBeInTheDocument();
  const [, options] = fetchMock.mock.calls.find(([, o]) => o?.method === 'POST');
  expect(JSON.parse(options.body)).toEqual({
    title: 'Slow', impact: 'minor', message: 'Looking', monitor_ids: [4],
  });
});

test('a subscribe error is shown', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => reply({ message: 'Too many subscription requests.' }, 429)));
  render(<SubscribeForm slug="acme" />);

  fireEvent.change(screen.getByLabelText(/updates by email/), { target: { value: 'a@b.co' } });
  fireEvent.click(screen.getByRole('button', { name: 'Subscribe' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Too many');
});

test('opening an email link changes nothing until the button is pressed', async () => {
  const fetchMock = vi.fn(async () => reply({ message: 'You are unsubscribed.' }));
  vi.stubGlobal('fetch', fetchMock);
  render(
    <MemoryRouter initialEntries={['/status-email/unsubscribe?token=1.abc']}>
      <Routes><Route path="/status-email/:action" element={<StatusEmailAction />} /></Routes>
    </MemoryRouter>
  );

  expect(fetchMock).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Unsubscribe' }));
  expect(await screen.findByRole('status')).toHaveTextContent('unsubscribed');
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ token: '1.abc' });
});

test('the chart breaks at gaps and dark accents stay readable', () => {
  const at = (hour) => [`2026-12-01T0${hour}:00:00Z`, 10];
  expect(toSegments([at(1), at(2), at(5)]).map((segment) => segment.length)).toEqual([2, 1]);

  const rgb = accentColours('#000033').link.match(/\d+/g).map(Number);
  expect(contrast(rgb, [11, 11, 11])).toBeGreaterThanOrEqual(4.5);
});
