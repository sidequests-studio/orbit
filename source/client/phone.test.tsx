// @vitest-environment jsdom
// 0.70 (phones): holding a finger down opens the menu a right-click opens (phone.ts).
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { followVisualViewport, installLongPress, useBackCloses } from './phone';

/** A touch event as a phone sends it (jsdom has no Touch, so the fingers are plain objects). */
function touch(target: Element, type: string, x = 40, y = 40) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const fingers = type === 'touchend' ? [] : [{ clientX: x, clientY: y }];
  Object.defineProperty(event, 'touches', { value: fingers });
  target.dispatchEvent(event);
  return event;
}

let message: HTMLElement;
const opened: MouseEvent[] = [];
beforeAll(() => {
  vi.useFakeTimers();
  installLongPress();
  message = document.createElement('div');
  document.body.append(message);
  message.addEventListener('contextmenu', (event) => opened.push(event));
});
afterAll(() => vi.useRealTimers());

test('a long press opens the menu where the finger is, and the tap after it is dropped', () => {
  touch(message, 'touchstart', 30, 70);
  vi.advanceTimersByTime(300);
  expect(opened).toHaveLength(0); // a tap isn't a long press
  vi.advanceTimersByTime(400);
  expect(opened).toHaveLength(1);
  expect([opened[0].clientX, opened[0].clientY]).toEqual([30, 70]);
  expect(touch(message, 'touchend').defaultPrevented).toBe(true);
});

test('a short tap, or a finger that moves (scrolling), opens nothing and is left alone', () => {
  opened.length = 0;
  touch(message, 'touchstart');
  vi.advanceTimersByTime(200);
  expect(touch(message, 'touchend').defaultPrevented).toBe(false);
  touch(message, 'touchstart', 40, 40);
  touch(message, 'touchmove', 40, 80);
  vi.advanceTimersByTime(1000);
  expect(opened).toHaveLength(0);
});

// 0.74.1: the tour closed, then the recovery key opened before the browser had gone back. A browser fixes where a Back
// lands when it's asked for, so the key's step jumped over and Done went back off Orbit. Its step now waits for it.
test('something opened while a Back is on its way gets its step once that Back has landed', async () => {
  vi.useRealTimers(); // the long-press tests above run on fake time
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  const { renderHook } = await import('@testing-library/react');
  const popped = () => new Promise((done) => window.addEventListener('popstate', done, { once: true }));
  const push = vi.spyOn(window.history, 'pushState');
  // A browser's Back: later, then popstate (jsdom doesn't go back).
  const back = vi
    .spyOn(window.history, 'back')
    .mockImplementation(() => void setTimeout(() => window.dispatchEvent(new PopStateEvent('popstate'))));
  const tour = renderHook(({ open }) => useBackCloses(open, () => {}), { initialProps: { open: true } });
  expect(push).toHaveBeenCalledTimes(1);
  const landed = popped();
  tour.rerender({ open: false });
  const key = renderHook(({ open }) => useBackCloses(open, () => {}), { initialProps: { open: true } });
  expect(push).toHaveBeenCalledTimes(1); // not yet: the tour's Back hasn't landed
  await landed;
  expect(push).toHaveBeenCalledTimes(2);
  key.rerender({ open: false });
  expect(back).toHaveBeenCalledTimes(2);
  // Closed before its step was added: no Back for a step that isn't there.
  const quick = renderHook(({ open }) => useBackCloses(open, () => {}), { initialProps: { open: true } });
  const next = renderHook(({ open }) => useBackCloses(open, () => {}), { initialProps: { open: false } });
  next.rerender({ open: true });
  quick.rerender({ open: false });
  next.rerender({ open: false });
  push.mockRestore();
  back.mockRestore();
  vi.unstubAllGlobals();
});

test("an iPhone's keyboard: the page is as tall as what's left and follows where the screen slid to", () => {
  const viewport = Object.assign(new EventTarget(), { height: 800, scale: 1, offsetTop: 0 });
  Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true });
  followVisualViewport();
  const style = document.documentElement.style;
  expect(style.getPropertyValue('--orbit-viewport-height')).toBe('800px');
  expect(style.getPropertyValue('--orbit-viewport-top')).toBe('0px');
  Object.assign(viewport, { height: 420, offsetTop: 380 }); // the keyboard opens and iOS slides the view down
  viewport.dispatchEvent(new Event('scroll'));
  expect(style.getPropertyValue('--orbit-viewport-height')).toBe('420px');
  expect(style.getPropertyValue('--orbit-viewport-top')).toBe('380px');
  Object.assign(viewport, { height: 300, scale: 2, offsetTop: 120 }); // a pinch-zoom pans: the page stays put
  viewport.dispatchEvent(new Event('resize'));
  expect(style.getPropertyValue('--orbit-viewport-top')).toBe('0px');
});
