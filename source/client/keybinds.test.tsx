// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';
import {
  beginShortcutCapture,
  belongsToTextField,
  commandKey,
  commandKeyName,
  formatShortcut,
  globalAccelerator,
  isCapturingShortcut,
  isTypingTarget,
  keepPageOnRelease,
  keyLabel,
  matchesShortcut,
  parseShortcut,
  pushToTalkKeyFromEvent,
  reservedShortcutReason,
  shortcutFromEvent,
  shortcutLabel,
  toAccelerator,
} from './keybinds';

const key = (
  code: string,
  modifiers: Partial<Record<'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey', boolean>> = {},
) => ({
  code,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ...modifiers,
});

afterEach(() => {
  document.body.innerHTML = '';
  Reflect.deleteProperty(window, 'nexusDesktop');
});

test('shortcuts parse and format in a fixed modifier order', () => {
  expect(parseShortcut('Ctrl+Shift+KeyM')).toEqual({
    ctrl: true,
    shift: true,
    alt: false,
    meta: false,
    code: 'KeyM',
  });
  expect(formatShortcut(parseShortcut('Shift+Ctrl+KeyM')!)).toBe('Ctrl+Shift+KeyM');
  expect(formatShortcut(parseShortcut('Meta+Alt+F13')!)).toBe('Alt+Meta+F13');
  expect(parseShortcut('Backquote')).toMatchObject({ ctrl: false, code: 'Backquote' });
  for (const invalid of ['', 'Ctrl+', 'Ctrl+Ctrl+KeyM', 'Hyper+KeyM', 'Ctrl+Key-M', '+KeyM'])
    expect(parseShortcut(invalid)).toBeNull();
});

test('a shortcut matches only with exactly the same modifiers', () => {
  expect(matchesShortcut(key('KeyM', { ctrlKey: true, shiftKey: true }), 'Ctrl+Shift+KeyM')).toBe(true);
  expect(matchesShortcut(key('KeyM', { ctrlKey: true }), 'Ctrl+Shift+KeyM')).toBe(false);
  expect(
    matchesShortcut(key('KeyM', { ctrlKey: true, shiftKey: true, altKey: true }), 'Ctrl+Shift+KeyM'),
  ).toBe(false);
  expect(matchesShortcut(key('KeyN', { ctrlKey: true, shiftKey: true }), 'Ctrl+Shift+KeyM')).toBe(false);
  expect(matchesShortcut(key('KeyM'), '')).toBe(false);
});

test('recorders wait for a non-modifier key and keep the held modifiers', () => {
  expect(shortcutFromEvent(key('ControlLeft', { ctrlKey: true }))).toBeNull();
  expect(shortcutFromEvent(key('ShiftRight', { shiftKey: true, ctrlKey: true }))).toBeNull();
  expect(shortcutFromEvent(key('Unidentified'))).toBeNull();
  expect(shortcutFromEvent(key('KeyD', { ctrlKey: true, shiftKey: true }))).toBe('Ctrl+Shift+KeyD');
  expect(shortcutFromEvent(key('F9'))).toBe('F9');
  expect(pushToTalkKeyFromEvent({ code: 'ControlLeft' })).toBe('ControlLeft');
  expect(pushToTalkKeyFromEvent({ code: '' })).toBeNull();
});

test('accelerators use Electron key names', () => {
  expect(toAccelerator('Ctrl+Shift+KeyM')).toBe('Control+Shift+M');
  expect(toAccelerator('Alt+Digit1')).toBe('Alt+1');
  expect(toAccelerator('Meta+F13')).toBe('Super+F13');
  expect(toAccelerator('Ctrl+Equal')).toBe('Control+=');
  expect(toAccelerator('Ctrl+Backquote')).toBe('Control+`');
  expect(toAccelerator('Ctrl+NumpadAdd')).toBe('Control+numadd');
  expect(toAccelerator('Ctrl+Numpad5')).toBe('Control+num5');
  expect(toAccelerator('Ctrl+ArrowUp')).toBe('Control+Up');
  expect(toAccelerator('Ctrl+Enter')).toBe('Control+Return');
  expect(toAccelerator('Ctrl+IntlRo')).toBeNull();
  expect(toAccelerator('')).toBeNull();
});

test('only shortcuts with Ctrl, Alt or the Windows key are taken system-wide', () => {
  expect(globalAccelerator('Ctrl+Shift+KeyM')).toBe('Control+Shift+M');
  expect(globalAccelerator('Alt+KeyM')).toBe('Alt+M');
  expect(globalAccelerator('Shift+F13')).toBe('Shift+F13');
  expect(globalAccelerator('Shift+KeyM')).toBeNull();
  expect(globalAccelerator('KeyM')).toBeNull();
  expect(globalAccelerator('F13')).toBeNull();
});

test('labels are short and readable', () => {
  expect(keyLabel('KeyM')).toBe('M');
  expect(keyLabel('Digit7')).toBe('7');
  expect(keyLabel('Backquote')).toBe('`');
  expect(keyLabel('Numpad3')).toBe('Num 3');
  expect(keyLabel('ControlLeft')).toBe('Left Ctrl');
  expect(keyLabel('F13')).toBe('F13');
  expect(keyLabel('Space')).toBe('Space');
  expect(shortcutLabel('Ctrl+Shift+KeyM')).toBe('Ctrl + Shift + M');
  expect(shortcutLabel('')).toBe('');
});

test('app and editing shortcuts are reserved', () => {
  expect(reservedShortcutReason('Ctrl+KeyK')).toMatch(/search/);
  expect(reservedShortcutReason('Ctrl+KeyC')).toMatch(/copies/);
  expect(reservedShortcutReason('Escape')).toMatch(/Esc/);
  expect(reservedShortcutReason('Ctrl+Shift+KeyM')).toBe('');
});

test('typing keys stay with text fields; modified keys and other targets do not', () => {
  document.body.innerHTML =
    '<textarea id="text"></textarea><input id="check" type="checkbox"><input id="name"><button id="go"></button>';
  const text = document.getElementById('text');
  const check = document.getElementById('check');
  expect(isTypingTarget(text)).toBe(true);
  expect(isTypingTarget(document.getElementById('name'))).toBe(true);
  expect(isTypingTarget(check)).toBe(false);
  expect(isTypingTarget(document.getElementById('go'))).toBe(false);
  expect(isTypingTarget(null)).toBe(false);
  expect(belongsToTextField({ ...key('Backquote'), target: text })).toBe(true);
  expect(belongsToTextField({ ...key('KeyM', { shiftKey: true }), target: text })).toBe(true);
  expect(belongsToTextField({ ...key('KeyM', { ctrlKey: true }), target: text })).toBe(false);
  expect(belongsToTextField({ ...key('F13'), target: text })).toBe(false);
  expect(belongsToTextField({ ...key('Backquote'), target: check })).toBe(false);
});

test('recording a key suspends system-wide shortcuts until every recorder ends', () => {
  const suspend = vi.fn(async () => undefined);
  Object.defineProperty(window, 'nexusDesktop', {
    configurable: true,
    value: { voiceShortcuts: { suspend, set: vi.fn(), onAction: vi.fn() } },
  });
  const first = beginShortcutCapture();
  const second = beginShortcutCapture();
  expect(isCapturingShortcut()).toBe(true);
  expect(suspend).toHaveBeenCalledTimes(1);
  expect(suspend).toHaveBeenLastCalledWith(true);
  first();
  first();
  expect(isCapturingShortcut()).toBe(true);
  second();
  expect(isCapturingShortcut()).toBe(false);
  expect(suspend).toHaveBeenCalledTimes(2);
  expect(suspend).toHaveBeenLastCalledWith(false);
});

test('0.71.3: the mouse back/forward button used as a shortcut does not take the page back when let go', () => {
  const release = (button: number) => {
    const event = new MouseEvent('mouseup', { button, cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  keepPageOnRelease({ button: 3 });
  expect(release(3)).toBe(true);
  // Only that one release.
  expect(release(3)).toBe(false);
  // The middle button never navigates: left alone.
  keepPageOnRelease({ button: 1 });
  expect(release(1)).toBe(false);
});

test("0.80: Orbit's own shortcuts (Ctrl+K, Ctrl+F…) use Cmd on a Mac and Ctrl elsewhere", () => {
  const platform = vi.spyOn(Navigator.prototype, 'platform', 'get');
  try {
    platform.mockReturnValue('MacIntel');
    expect(commandKey({ ctrlKey: false, metaKey: true })).toBe(true);
    // On a Mac, Ctrl+K stays the text box's own "delete to the end of the line".
    expect(commandKey({ ctrlKey: true, metaKey: false })).toBe(false);
    expect(commandKeyName()).toBe('Cmd');
    platform.mockReturnValue('Win32');
    expect(commandKey({ ctrlKey: true, metaKey: false })).toBe(true);
    expect(commandKey({ ctrlKey: false, metaKey: true })).toBe(false);
    expect(commandKey({ ctrlKey: true, metaKey: true })).toBe(false);
    expect(commandKeyName()).toBe('Ctrl');
  } finally {
    platform.mockRestore();
  }
});
