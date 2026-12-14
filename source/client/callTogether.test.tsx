// @vitest-environment jsdom
// 0.81.1 (security): the call chat and watching together. In an encrypted call a call-chat line went to the host as
// readable text; and a link to a video file on any site loaded for everyone in the call as soon as one person picked
// it, telling that site their internet addresses.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import type { CallChatLine, User, WatchState } from '../shared/types';

const host = vi.hoisted(() => ({
  watch: null as WatchState | null,
  posts: [] as { path: string; body: unknown }[],
}));
vi.mock('idb', () => ({ openDB: async () => ({}) }));
vi.mock('./api', () => ({
  api: vi.fn(async (path: string) => (path.startsWith('/watch/') ? host.watch : [])),
  post: vi.fn(async (path: string, body: object) => {
    host.posts.push({ path, body });
    return { id: 'l1', authorId: 'me', body: '🔒', createdAt: 0, ...body };
  }),
  remove: vi.fn(),
}));
vi.mock('./liveSocket', () => ({ useLiveSocket: () => null }));
// An app whose encryption is ready, in an encrypted call.
vi.mock('./e2ee', () => ({
  mustSeal: vi.fn(() => true),
  settleBeforeSending: vi.fn(async () => {}),
  withFreshKey: vi.fn((_chatId: string, run: (attempt: number) => Promise<unknown>) => run(0)),
  sealCallLine: vi.fn(async () => ({ clientNonce: 'nonce-1', e2ee: 'e1.sealed' })),
  openCallLine: vi.fn(async (_chatId: string, line: CallChatLine) => line),
}));
import { CallChat, WatchTogether } from './CallTogether';

const me = { id: 'me', username: 'me', displayName: 'Me' } as User;
beforeEach(() => {
  host.posts = [];
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => undefined });
  Object.defineProperty(HTMLMediaElement.prototype, 'play', { configurable: true, value: async () => undefined });
  Object.defineProperty(HTMLMediaElement.prototype, 'pause', { configurable: true, value: () => undefined });
});

test('0.81.1: in an encrypted call a call-chat line goes sealed, never as readable text', async () => {
  render(<CallChat room={{ type: 'conversation', id: 'chat-1' }} me={me} users={[]} onClose={vi.fn()} />);
  const field = screen.getByLabelText('Message the call');
  fireEvent.change(field, { target: { value: 'the spare key is under the mat' } });
  await act(async () => {
    fireEvent.submit(field.closest('form')!);
  });
  expect(host.posts).toEqual([
    { path: '/call-chat/conversation/chat-1', body: { clientNonce: 'nonce-1', e2ee: 'e1.sealed' } },
  ]);
  expect(JSON.stringify(host.posts)).not.toContain('spare key');
});

test('0.81.1: a video file on another site loads only when this viewer asks; Orbit’s own videos load at once', async () => {
  const room = { type: 'channel' as const, id: 'voice-1' };
  host.watch = { url: 'https://tracker.example/v.mp4?r=1', name: 'funny', playing: true, time: 0, by: 'u2', at: Date.now() };
  const first = render(<WatchTogether room={room} users={[]} />);
  const load = await screen.findByRole('button', { name: /Load the video from tracker\.example/ });
  expect(first.container.querySelector('video')).toBeNull();
  await act(async () => {
    fireEvent.click(load);
  });
  expect(first.container.querySelector('video')?.getAttribute('src')).toBe('https://tracker.example/v.mp4?r=1');
  first.unmount();

  host.watch = { ...host.watch, url: '/api/attachments/0b9f6c1e-2b7a-4c3e-9f1a-1234567890ab' };
  const second = render(<WatchTogether room={room} users={[]} />);
  await vi.waitFor(() => expect(second.container.querySelector('video')).not.toBeNull());
  expect(screen.queryByRole('button', { name: /Load the video/ })).toBeNull();
});
