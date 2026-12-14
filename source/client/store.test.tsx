import { beforeEach, describe, expect, test } from 'vitest';
import { MAX_SHORTCUTS, useUI } from './store';

describe('account shortcuts', () => {
  beforeEach(() => {
    useUI.setState({ navigationByUser: {}, selection: null, activeServerId: null });
  });

  test('caps the list, keeps accounts separate, and prunes inaccessible targets', () => {
    const state = useUI.getState;
    for (let index = 0; index < MAX_SHORTCUTS; index++) {
      expect(state().toggleShortcut('owner', { type: 'channel', id: `channel-${index}` })).toBe(true);
    }
    expect(state().toggleShortcut('owner', { type: 'conversation', id: 'overflow' })).toBe(false);
    expect(state().navigationByUser.owner.shortcuts).toHaveLength(MAX_SHORTCUTS);
    expect(state().navigationByUser.peer).toBeUndefined();

    state().pruneShortcuts('owner', ['channel:channel-0', 'channel:channel-1']);
    expect(state().navigationByUser.owner.shortcuts).toEqual([
      { type: 'channel', id: 'channel-0' },
      { type: 'channel', id: 'channel-1' },
    ]);
    expect(state().toggleShortcut('owner', { type: 'conversation', id: 'new-dm' })).toBe(true);
    expect(state().toggleShortcut('owner', { type: 'conversation', id: 'new-dm' })).toBe(true);
    expect(state().navigationByUser.owner.shortcuts).toHaveLength(2);
  });

  test('clears active navigation on account switch but preserves each account’s shortcuts', () => {
    const state = useUI.getState;
    state().toggleShortcut('owner', { type: 'channel', id: 'general' });
    state().toggleShortcut('peer', { type: 'conversation', id: 'friend' });
    useUI.setState({ selection: { type: 'channel', id: 'general' }, activeServerId: 'server-1' });
    state().resetSession();

    expect(state().selection).toBeNull();
    expect(state().activeServerId).toBeNull();
    expect(state().navigationByUser.owner.shortcuts).toEqual([{ type: 'channel', id: 'general' }]);
    expect(state().navigationByUser.peer.shortcuts).toEqual([{ type: 'conversation', id: 'friend' }]);
  });
});

describe('0.70: phones show the list or what is open', () => {
  beforeEach(() => useUI.setState({ selection: null, activeServerId: null, phoneOpen: false }));

  test('opening something shows it; Orbit picking a first channel or chat by itself does not', () => {
    const state = useUI.getState;
    state().autoSelect({ type: 'channel', id: 'general' });
    expect(state().selection).toEqual({ type: 'channel', id: 'general' });
    expect(state().phoneOpen).toBe(false);
    // Tapping the same channel still opens it.
    state().select({ type: 'channel', id: 'general' });
    expect(state().phoneOpen).toBe(true);
    state().closePhoneView();
    expect(state().phoneOpen).toBe(false);
    expect(state().selection).toEqual({ type: 'channel', id: 'general' });
  });

  test('another server, or nothing selected, goes back to the list', () => {
    const state = useUI.getState;
    state().select({ type: 'channel', id: 'general' });
    state().setActiveServer('server-2');
    expect(state().phoneOpen).toBe(false);
    state().select({ type: 'conversation', id: 'friend' });
    state().select(null);
    expect(state().phoneOpen).toBe(false);
    // Signing out from inside a chat: the next account starts on the list.
    state().select({ type: 'conversation', id: 'friend' });
    state().resetSession();
    expect(state().phoneOpen).toBe(false);
  });
});
