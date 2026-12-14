// @vitest-environment jsdom
// Day 2 #7: a sign-in this PC hasn't seen before drops from the bell and stays in the inbox; the first check only remembers.
import { beforeEach, expect, test, vi } from 'vitest';
import { checkNewSignIns, type DeviceSession } from './AccountSecurity';
import { useBellNotes } from './bellNotes';
import { readLocalNotices } from './localInbox';

const state = vi.hoisted(() => ({ sessions: [] as DeviceSession[] }));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  api: vi.fn(async () => ({ sessions: state.sessions })),
}));

const session = (id: string, device: string, current = false): DeviceSession => ({
  id,
  device,
  createdAt: Date.UTC(2026, 10, 8, 9, 30),
  lastSeenAt: null,
  current,
});
const settle = async () => {
  checkNewSignIns('me');
  // Done once this PC remembers every sign-in the server listed.
  await vi.waitFor(() =>
    expect(JSON.parse(localStorage.getItem('orbit:known-sign-ins:me') ?? '[]')).toHaveLength(
      state.sessions.length,
    ),
  );
};

beforeEach(() => {
  localStorage.clear();
  useBellNotes.setState({ notes: [] });
});

test('the first check remembers, later ones note only new sign-ins from other devices', async () => {
  state.sessions = [
    session('a'.repeat(32), 'Orbit app on Windows', true),
    session('b'.repeat(32), 'Safari on Mac'),
  ];
  await settle();
  expect(useBellNotes.getState().notes).toEqual([]);
  expect(readLocalNotices('me')).toEqual([]);

  state.sessions = [...state.sessions, session('c'.repeat(32), 'Chrome on Android')];
  await settle();
  await vi.waitFor(() => expect(useBellNotes.getState().notes).toHaveLength(1));
  expect(useBellNotes.getState().notes[0]).toMatchObject({ kind: 'security', title: 'New sign-in' });
  expect(useBellNotes.getState().notes[0].text).toContain('Chrome on Android');
  expect(readLocalNotices('me').map((notice) => notice.title)).toEqual(['New sign-in to your account']);

  // Seen once, never again; this device's own new sign-in isn't news.
  state.sessions = [...state.sessions, session('d'.repeat(32), 'Orbit app on Windows', true)];
  await settle();
  expect(useBellNotes.getState().notes).toHaveLength(1);
  expect(JSON.parse(localStorage.getItem('orbit:known-sign-ins:me')!)).toHaveLength(4);
});
