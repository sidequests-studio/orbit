// @vitest-environment jsdom
// 0.81 (release): Message requests — their own row above the direct messages, a list with the person, when, and
// Accept / Decline / Block, and none of them in the chat list itself.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import type { Bootstrap, Conversation, User } from '../shared/types';

const calls = vi.hoisted(() => ({
  post: vi.fn(async () => ({ ok: true })),
  remove: vi.fn(async () => ({ ok: true })),
}));
vi.mock('./api', async (original) => ({ ...(await original<typeof import('./api')>()), ...calls }));
// The chat list's module brings the offline cache along (IndexedDB, which this test has no use for).
vi.mock('./offline', () => ({}));

import { MessageRequestBar, MessageRequests } from './messageRequests';
import { DirectSidebar } from './workspace/sidebars';

const person = (id: string, displayName: string) =>
  ({
    id,
    username: id,
    displayName,
    bio: '',
    status: 'online',
    avatarUrl: null,
    bannerUrl: null,
    activityText: '',
    activityExpiresAt: null,
    createdAt: 1,
  }) as User;
const me = person('me', 'Me');
const ben = person('ben', 'Ben');
const dan = person('dan', 'Dan');
const chat = (id: string, other: User, extra: Partial<Conversation> = {}) =>
  ({
    id,
    name: null,
    kind: 'dm',
    members: [me, other],
    muted: false,
    hidden: false,
    unread: 0,
    lastMessageAt: Date.UTC(2026, 11, 8, 9, 15),
    ...extra,
  }) as Conversation;
const data = {
  me,
  users: [me, ben, dan],
  servers: [],
  conversations: [chat('c-ben', ben, { request: true }), chat('c-dan', dan, { unread: 2 })],
  calling: { sfuAvailable: false },
  settings: { theme: 'midnight', accentColor: null, reduceMotion: false, notifications: false },
  features: ['message-requests'],
} as Bootstrap;
const wrap = (node: ReactNode) =>
  render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test('the requests list: open to read, Accept, Decline and Block', async () => {
  const onOpen = vi.fn();
  const onChange = vi.fn(async () => undefined);
  const notify = vi.fn();
  wrap(<MessageRequests data={data} onOpen={onOpen} onChange={onChange} notify={notify} />);

  fireEvent.click(screen.getByRole('button', { name: 'Message requests (1)' }));
  const dialog = await screen.findByRole('dialog', { name: 'Message requests' });
  expect(within(dialog).getByText('Ben')).toBeTruthy();
  expect(within(dialog).queryByText('Dan')).toBeNull();
  expect(
    within(dialog).getByText(
      new Date(Date.UTC(2026, 11, 8, 9, 15)).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }),
    ),
  ).toBeTruthy();

  fireEvent.click(within(dialog).getByRole('button', { name: 'Accept' }));
  await waitFor(() => expect(calls.post).toHaveBeenCalledWith('/message-requests/c-ben/accept', {}));
  await waitFor(() => expect(onChange).toHaveBeenCalled());
  fireEvent.click(within(dialog).getByRole('button', { name: 'Decline' }));
  await waitFor(() => expect(calls.post).toHaveBeenCalledWith('/message-requests/c-ben/decline', {}));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Block' }));
  await waitFor(() => expect(calls.post).toHaveBeenCalledWith('/blocks/ben', {}));

  // Reading it opens the chat (and doesn't answer the request).
  calls.post.mockClear();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Read the messages from Ben' }));
  expect(onOpen).toHaveBeenCalledWith(data.conversations[0]);
  expect(calls.post).not.toHaveBeenCalled();
});

test('no row without requests; the chat list leaves requests out', () => {
  const quiet = { ...data, conversations: [data.conversations[1]] };
  const { unmount } = wrap(
    <MessageRequests
      data={quiet}
      onOpen={vi.fn()}
      onChange={vi.fn(async () => undefined)}
      notify={vi.fn()}
    />,
  );
  expect(screen.queryByRole('button', { name: /Message requests/ })).toBeNull();
  unmount();

  wrap(
    <DirectSidebar
      data={data}
      presence={new Set()}
      blockedIds={new Set()}
      conversationMenu={() => []}
      selection={null}
      onSelect={vi.fn()}
      onNew={vi.fn()}
      onChange={vi.fn(async () => undefined)}
      notify={vi.fn()}
    />,
  );
  expect(screen.getByRole('button', { name: 'Message requests (1)' })).toBeTruthy();
  const rows = [...document.querySelectorAll('[data-chat-row]')].map((row) =>
    row.getAttribute('data-chat-row'),
  );
  expect(rows).toEqual(['c-dan']);
});

test('the bar inside an opened request answers it there', async () => {
  const notify = vi.fn();
  wrap(<MessageRequestBar conversation={data.conversations[0]} meId="me" notify={notify} />);
  const bar = screen.getByRole('region', { name: 'Message request' });
  expect(within(bar).getByText('Ben')).toBeTruthy();
  expect(bar.textContent).toContain("won't see that you've read it");

  fireEvent.click(within(bar).getByRole('button', { name: 'Accept' }));
  await waitFor(() => expect(calls.post).toHaveBeenCalledWith('/message-requests/c-ben/accept', {}));
  await waitFor(() => expect(notify).toHaveBeenCalledWith('Ben is in your direct messages now'));
  fireEvent.click(within(bar).getByRole('button', { name: 'Decline' }));
  await waitFor(() => expect(calls.post).toHaveBeenCalledWith('/message-requests/c-ben/decline', {}));
  fireEvent.click(within(bar).getByRole('button', { name: 'Block' }));
  await waitFor(() => expect(calls.post).toHaveBeenCalledWith('/blocks/ben', {}));
});
