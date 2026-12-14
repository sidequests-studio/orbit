// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useReducedInterfaceMotion } from './motionPreference';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('system changes are live, manual reduction overrides them, and listeners are removed', () => {
  const listeners = new Set<() => void>();
  const preference = {
    matches: false,
    addEventListener: (_event: string, callback: () => void) => listeners.add(callback),
    removeEventListener: (_event: string, callback: () => void) => listeners.delete(callback),
  };
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => preference),
  );
  const { result, rerender, unmount } = renderHook(({ forced }) => useReducedInterfaceMotion(forced), {
    initialProps: { forced: false },
  });
  expect(result.current).toBe(false);
  act(() => {
    preference.matches = true;
    listeners.forEach((change) => change());
  });
  expect(result.current).toBe(true);
  rerender({ forced: true });
  act(() => {
    preference.matches = false;
    listeners.forEach((change) => change());
  });
  expect(result.current).toBe(true);
  rerender({ forced: false });
  expect(result.current).toBe(false);
  unmount();
  expect(listeners.size).toBe(0);
});
