// @vitest-environment jsdom
// 0.81 (Day 1, gap day): reading and keyboard — the unread bar, compact messages, jump to date, the shortcut list.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Message } from '../shared/types';
import { AccessibilitySettings } from './chatLook';
import { APP_SHORTCUTS, reservedShortcutReason, shortcutList } from './keybinds';
import { DEFAULT_MEDIA_PREFERENCES, saveMediaPreferences } from './mediaPreferences';
import { SHORTCUT_HELP_EVENT, ShortcutHelp } from './shortcutHelp';
import { dayStart } from './workspace/jumpToDate';
import { time } from './workspace/shared';
import { UnreadBar, UnreadDivider, unreadLabel, unreadStart } from './workspace/unreadBar';

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

describe('jump to the first unread', () => {
  const at = (id: string, author: string, extra: Partial<Message> = {}) =>
    ({ id, author: { id: author }, deletedAt: null, ...extra }) as Message;
  const chat = [at('1', 'bo'), at('2', 'bo'), at('3', 'me'), at('4', 'bo'), at('5', 'bo')];

  test('the New line is the first of the unread ones from others, counted back from the newest at opening', () => {
    expect(unreadStart(chat, 'me', 0, '5', true)).toBeNull();
    expect(unreadStart(chat, 'me', 2, '5', true)).toBe('4');
    expect(unreadStart(chat, 'me', 3, '5', false)).toBe('2');
    // Messages arriving after you opened the chat don't move it.
    expect(unreadStart([...chat, at('6', 'bo'), at('7', 'bo')], 'me', 2, '5', false)).toBe('4');
  });

  test('further back than what is loaded: wait for older messages, or give up when there are none', () => {
    expect(unreadStart(chat, 'me', 9, '5', true)).toBe('older');
    expect(unreadStart(chat, 'me', 9, '5', false)).toBeNull();
  });

  test('"N new messages since 14:02", with the day when it was not today', () => {
    const now = new Date(2026, 11, 8, 18, 0).getTime();
    const earlier = new Date(2026, 11, 8, 14, 2).getTime();
    expect(unreadLabel(3, earlier, now)).toBe(`3 new messages since ${time(earlier)}`);
    expect(unreadLabel(1, earlier, now)).toBe(`1 new message since ${time(earlier)}`);
    expect(unreadLabel(12, new Date(2026, 11, 6, 9, 30).getTime(), now)).toMatch(
      /^12 new messages since .+ .+/,
    );
    expect(unreadLabel(12, new Date(2026, 11, 6, 9, 30).getTime(), now)).not.toBe(
      `12 new messages since ${time(new Date(2026, 11, 6, 9, 30).getTime())}`,
    );
    expect(unreadLabel(60)).toBe('60 new messages');
  });

  test('the bar waits a moment (the New line may already be on screen), then offers Jump and Mark as read', () => {
    vi.useFakeTimers();
    const onJump = vi.fn();
    const onMarkRead = vi.fn();
    const { rerender } = render(
      <UnreadBar
        shown
        label="3 new messages since 14:02"
        busy={false}
        onJump={onJump}
        onMarkRead={onMarkRead}
      />,
    );
    expect(screen.queryByRole('region', { name: 'Unread messages' })).toBeNull();
    act(() => vi.advanceTimersByTime(400));
    expect(screen.getByRole('region', { name: 'Unread messages' }).textContent).toContain(
      '3 new messages since 14:02',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Jump' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mark as read' }));
    expect(onJump).toHaveBeenCalledOnce();
    expect(onMarkRead).toHaveBeenCalledOnce();
    rerender(<UnreadBar shown label="x" busy onJump={onJump} onMarkRead={onMarkRead} />);
    expect((screen.getByRole('button', { name: 'Loading…' }) as HTMLButtonElement).disabled).toBe(true);
  });

  test('the New line tells once it has been on screen', () => {
    let report: (entries: Partial<IntersectionObserverEntry>[]) => void = () => undefined;
    const disconnect = vi.fn();
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: typeof report) {
          report = callback;
        }
        observe() {}
        disconnect = disconnect;
      },
    );
    const onSeen = vi.fn();
    render(<UnreadDivider onSeen={onSeen} />);
    expect(screen.getByRole('separator', { name: 'Unread messages start here' }).textContent).toBe('New');
    report([{ isIntersecting: false }]);
    expect(onSeen).not.toHaveBeenCalled();
    report([{ isIntersecting: true }]);
    expect(onSeen).toHaveBeenCalledOnce();
    expect(disconnect).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe('compact message display', () => {
  test('Settings → Look & feel: Cozy by default, Compact kept on this PC', () => {
    render(<AccessibilitySettings userId="reader" />);
    const display = screen.getByLabelText('Message display') as HTMLSelectElement;
    expect(display.value).toBe('cozy');
    fireEvent.change(display, { target: { value: 'compact' } });
    expect(JSON.parse(localStorage.getItem('orbit:accessibility:reader')!)).toMatchObject({
      compact: true,
      textSize: 100,
    });
    expect((screen.getByLabelText('Message display') as HTMLSelectElement).value).toBe('compact');
    // The other settings keep it.
    fireEvent.change(screen.getByLabelText('Message text size'), { target: { value: '115' } });
    expect(JSON.parse(localStorage.getItem('orbit:accessibility:reader')!)).toMatchObject({
      compact: true,
      textSize: 115,
    });
  });
});

describe('jump to date', () => {
  test('a picked day starts at its midnight here', () => {
    expect(dayStart('2026-01-05')).toBe(new Date(2026, 0, 5).getTime());
    expect(dayStart('2026-02-31')).toBeUndefined();
    expect(dayStart('')).toBeUndefined();
    expect(dayStart('5/1/2026')).toBeUndefined();
  });
});

describe('keyboard shortcut help', () => {
  test('the list is keybinds.ts: every Orbit shortcut, then your call shortcuts as set', () => {
    const defaults = shortcutList(DEFAULT_MEDIA_PREFERENCES);
    expect(defaults.slice(0, APP_SHORTCUTS.length).map((row) => row.action)).toEqual(
      APP_SHORTCUTS.map((row) => row.action),
    );
    expect(defaults.find((row) => row.action === 'Jump to a chat, channel, server or person')?.keys).toEqual([
      'Ctrl + K',
    ]);
    expect(defaults.find((row) => row.action === 'Go back')?.keys).toEqual([
      'Alt + Left',
      'Mouse back button',
    ]);
    expect(defaults.filter((row) => row.group === 'Calls')).toEqual([
      { group: 'Calls', action: 'Mute or unmute', keys: ['Ctrl + Shift + M'] },
      { group: 'Calls', action: 'Deafen or undeafen', keys: ['Ctrl + Shift + D'] },
    ]);
    const changed = shortcutList({
      ...DEFAULT_MEDIA_PREFERENCES,
      muteShortcut: 'Alt+KeyQ',
      deafenShortcut: '',
      clipShortcut: 'Mouse3',
      pushToTalk: true,
      pushToTalkKey: 'KeyV',
    });
    expect(changed.filter((row) => row.group === 'Calls')).toEqual([
      { group: 'Calls', action: 'Mute or unmute', keys: ['Alt + Q'] },
      { group: 'Calls', action: 'Clip the screen share', keys: ['Middle mouse button'] },
      { group: 'Calls', action: 'Push to talk (hold)', keys: ['V'] },
    ]);
    // A call shortcut can't take Ctrl+/ from the list.
    expect(reservedShortcutReason('Ctrl+Slash')).toMatch(/shortcuts/);
  });

  test('Ctrl+/ opens the list with your own shortcuts, Esc closes it; Settings → Help opens it too', () => {
    saveMediaPreferences('keys', { ...DEFAULT_MEDIA_PREFERENCES, muteShortcut: 'Alt+KeyQ' });
    render(<ShortcutHelp userId="keys" />);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.keyDown(window, { key: '/', code: 'Slash', ctrlKey: true });
    const dialog = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
    for (const shortcut of APP_SHORTCUTS) expect(dialog.textContent).toContain(shortcut.action);
    for (const group of ['Navigation', 'Messages', 'Calls'])
      expect(screen.getByRole('region', { name: group })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Calls' }).textContent).toContain('Alt + Q');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => void window.dispatchEvent(new CustomEvent(SHORTCUT_HELP_EVENT)));
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeTruthy();
  });
});
