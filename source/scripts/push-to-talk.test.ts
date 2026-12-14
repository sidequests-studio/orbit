import { createRequire } from 'node:module';
import { expect, test } from 'vitest';
const require = createRequire(import.meta.url);
const { createPushToTalk, keycodeFor } = require('../electron/push-to-talk.cjs');

const KEYS = { V: 47, Backquote: 41, F13: 91, Ctrl: 29, CtrlRight: 3613, '5': 6 };

test('0.57: push-to-talk key codes map to the keyboard add-on', () => {
  expect(keycodeFor('KeyV', KEYS)).toBe(47);
  expect(keycodeFor('Backquote', KEYS)).toBe(41);
  expect(keycodeFor('F13', KEYS)).toBe(91);
  expect(keycodeFor('ControlRight', KEYS)).toBe(3613);
  expect(keycodeFor('Digit5', KEYS)).toBe(6);
  expect(keycodeFor('MediaPlayPause', KEYS)).toBeNull();
  expect(keycodeFor('Key V; rm', KEYS)).toBeNull();
});

test('0.57: only the push-to-talk key, and only while Orbit is not in front, reaches the window', () => {
  const listeners: Record<string, (event: { keycode: number }) => void> = {};
  let running = false;
  const addon = {
    UiohookKey: KEYS,
    uIOhook: {
      on: (name: string, listener: (event: { keycode: number }) => void) => (listeners[name] = listener),
      off: (name: string) => delete listeners[name],
      start: () => (running = true),
      stop: () => (running = false),
    },
  };
  const sent: boolean[] = [];
  let focused = false;
  const ptt = createPushToTalk(
    (down: boolean) => sent.push(down),
    () => focused,
    () => addon,
  );

  expect(ptt.set('KeyV')).toBe(true);
  expect(running).toBe(true);
  listeners.keydown({ keycode: 30 }); // another key: nothing
  listeners.keydown({ keycode: 47 });
  listeners.keydown({ keycode: 47 }); // held (key repeat): still one "down"
  listeners.keyup({ keycode: 47 });
  expect(sent).toEqual([true, false]);

  // Inside Orbit the page handles the key, so the add-on stays quiet.
  focused = true;
  listeners.keydown({ keycode: 47 });
  listeners.keyup({ keycode: 47 });
  expect(sent).toEqual([true, false]);

  // Held while switching key: let go first; off stops listening.
  focused = false;
  listeners.keydown({ keycode: 47 });
  expect(ptt.set('Backquote')).toBe(true);
  expect(sent).toEqual([true, false, true, false]);
  expect(ptt.set('')).toBe(false);
  expect(running).toBe(false);
  expect(ptt.set('MediaPlayPause')).toBe(false);
});
