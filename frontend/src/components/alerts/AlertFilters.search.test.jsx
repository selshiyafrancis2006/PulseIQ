import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import AlertFilters from './AlertFilters';

const baseFilters = {
  severity: '', host: '', metric: '', status: '', range: 'all', from: '',
  to: '', sort: 'newest', kind: '', rule: '', acknowledgement: '', search: '',
};

function renderFilters(filters = baseFilters, setFilter = vi.fn()) {
  const view = render(<AlertFilters filters={filters} setFilter={setFilter} />);
  return { setFilter, view };
}

const box = () => screen.getByRole('searchbox', { name: 'Search alerts' });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('AlertFilters search box', () => {
  test('waits for a pause in typing, then searches once', () => {
    const { setFilter } = renderFilters();

    fireEvent.change(box(), { target: { value: 'c' } });
    act(() => vi.advanceTimersByTime(200));
    fireEvent.change(box(), { target: { value: 'cpu' } });
    act(() => vi.advanceTimersByTime(299));

    expect(setFilter).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(1));

    expect(setFilter).toHaveBeenCalledTimes(1);
    expect(setFilter).toHaveBeenCalledWith('search', 'cpu');
  });

  test('trims the text and clears the filter when emptied', () => {
    const { setFilter } = renderFilters({ ...baseFilters, search: 'web' });

    fireEvent.change(box(), { target: { value: '   ' } });
    act(() => vi.advanceTimersByTime(300));

    expect(setFilter).toHaveBeenCalledWith('search', '');
  });

  test('shows URL search changes without searching again', () => {
    const { view, setFilter } = renderFilters({ ...baseFilters, search: 'web' });

    expect(box()).toHaveValue('web');

    view.rerender(
      <AlertFilters filters={{ ...baseFilters, search: '' }} setFilter={setFilter} />
    );

    expect(box()).toHaveValue('');

    act(() => vi.advanceTimersByTime(500));

    expect(setFilter).not.toHaveBeenCalled();
  });
});
