// @vitest-environment jsdom
// 0.67.3: the problem reports of 11–12 Nov. Item numbers are the report numbers.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { User } from '../shared/types';
import { CallView } from './CallView';
import { DEFAULT_MEDIA_PREFERENCES, readMediaPreferences } from './mediaPreferences';
import { OverlayHost, openContextMenu } from './overlays';
import { OVERLAY_PLACES, overlaySide } from './Popout';
import { Modal } from './ui/Modal';
import type { HybridCall } from './useHybridCall';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const me = { id: 'me', username: 'me', displayName: 'Me', status: 'online' } as User;
const host = (
  <OverlayHost
    users={[]}
    me={me}
    presence={new Set()}
    onMessage={vi.fn()}
    onEditProfile={vi.fn()}
    userMenu={() => []}
  />
);
// Radix starts listening for presses outside a dialog one tick after it opens.
const tick = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

test('report 7: a right-click menu over Settings can be used — pressing it or Esc doesn’t close the dialog', async () => {
  const closed = vi.fn();
  const removed = vi.fn();
  render(
    <>
      <Modal open onOpenChange={closed} title="Settings">
        <button
          type="button"
          onContextMenu={(event) =>
            openContextMenu(event, [{ label: 'Remove from quick settings', onSelect: removed }])
          }
        >
          Do not disturb
        </button>
      </Modal>
      {host}
    </>,
  );
  await tick();
  fireEvent.contextMenu(screen.getByText('Do not disturb'));
  // Everything outside an open dialog is hidden from screen readers, the menu too: `hidden` finds it anyway.
  const item = screen.getByRole('menuitem', { name: 'Remove from quick settings', hidden: true });
  fireEvent.pointerDown(item);
  await tick();
  expect(closed).not.toHaveBeenCalled();
  fireEvent.click(item);
  expect(removed).toHaveBeenCalledTimes(1);

  // Esc closes the menu first, the dialog only the next time.
  fireEvent.contextMenu(screen.getByText('Do not disturb'));
  expect(screen.getByRole('menu', { hidden: true })).toBeTruthy();
  fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(screen.queryByRole('menu', { hidden: true })).toBeNull();
  expect(closed).not.toHaveBeenCalled();
  fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(closed).toHaveBeenCalledWith(false);
});

test('report 5: Call chat is under More options, not a button on the call bar', () => {
  const call = {
    room: { type: 'conversation', id: 'dm-1', video: false },
    local: null,
    remote: {},
    peerStats: {},
    screen: null,
    error: null,
  } as unknown as HybridCall;
  render(
    <>
      <CallView
        call={call}
        me={me}
        users={[me]}
        layout="stage"
        title="Orbit"
        onLeave={() => {}}
        extras={{ soundboard: false, draw: false, chat: true, serverId: null, canManageServer: false }}
      />
      {host}
    </>,
  );
  const bar = screen.getByRole('toolbar', { name: 'Call controls' });
  expect(bar.querySelector('[title="Call chat"]')).toBeNull();
  fireEvent.click(screen.getByTitle('More options'));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Call chat' }));
  expect(screen.getByLabelText('Message the call')).toBeTruthy();
});

test('report 4: the overlay starts on the right, and a saved place is kept inside 0–100', () => {
  expect([DEFAULT_MEDIA_PREFERENCES.talkOverlayX, DEFAULT_MEDIA_PREFERENCES.talkOverlayY]).toEqual([100, 50]);
  expect(OVERLAY_PLACES[0]).toEqual({ label: 'Right', x: 100, y: 50 });
  localStorage.setItem(
    'nexus-media-preferences:v1:me',
    JSON.stringify({ talkOverlayX: 37.4, talkOverlayY: 900 }),
  );
  const saved = readMediaPreferences('me');
  expect([saved.talkOverlayX, saved.talkOverlayY]).toEqual([37, 100]);
  // The list hugs the side of its window that is against the screen's edge.
  expect([overlaySide(0), overlaySide(50), overlaySide(100)]).toEqual(['start', 'center', 'end']);
});
