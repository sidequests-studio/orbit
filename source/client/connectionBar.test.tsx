// @vitest-environment jsdom
// Day 2 #3: the "Can't reach the server" bar (client/connectionBar.tsx).
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
vi.mock('idb', () => ({ openDB: async () => ({}) }));
import { ConnectionBar } from './connectionBar';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

test('stays quiet for short drops and at start, then says it is reconnecting, then "back online" for a moment', () => {
  const { rerender } = render(<ConnectionBar connected={false} userId="u1" />);
  act(() => void vi.advanceTimersByTime(2900));
  expect(screen.queryByRole('status')).toBeNull();
  rerender(<ConnectionBar connected userId="u1" />);
  act(() => void vi.advanceTimersByTime(5000));
  expect(screen.queryByRole('status')).toBeNull();

  rerender(<ConnectionBar connected={false} userId="u1" />);
  act(() => void vi.advanceTimersByTime(3000));
  expect(screen.getByRole('status').textContent).toContain('Can’t reach the server — reconnecting…');
  expect(screen.getByRole('status').textContent).toContain('go out when you’re back');
  rerender(<ConnectionBar connected userId="u1" />);
  expect(screen.getByRole('status').textContent).toContain('Back online');
  act(() => void vi.advanceTimersByTime(3000));
  expect(screen.queryByRole('status')).toBeNull();
});

test('offline shows at once, and says sends are marked "not sent" when sending later is off', () => {
  localStorage.setItem('orbit-send-when-online:u1', 'off');
  const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  try {
    render(<ConnectionBar connected={false} userId="u1" />);
    act(() => void vi.advanceTimersByTime(0));
    const text = screen.getByRole('status').textContent;
    expect(text).toContain('You’re offline.');
    expect(text).toContain('press Retry');
  } finally {
    onLine.mockRestore();
  }
});
