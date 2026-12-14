// @vitest-environment jsdom
// 0.81 (release): "(edited)" opens Edit history — earlier versions with their times, sealed ones opened by the same
// opener as messages (client/api.ts), and "Can't open this version" for one that doesn't open.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';
import type { Message, User } from '../shared/types';
import { setResponseOpener } from './api';
import { EditedButton, type MessageVersion } from './editHistory';

const author = { id: 'amy', username: 'amy', displayName: 'Amy' } as User;
const message = {
  id: 'm1',
  scopeType: 'conversation',
  scopeId: 'c1',
  author,
  body: 'meet at 7',
  editedAt: Date.UTC(2026, 11, 8, 12, 30),
  clientNonce: 'n1',
} as Message;
const outside = { id: 'm1', scopeId: 'c1', author: { id: 'amy' }, clientNonce: 'n1' };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('lists earlier versions, opening sealed ones on this device, and says when one cannot be opened', async () => {
  const versions = [
    { ...outside, body: '', e2ee: 'e1.good', writtenAt: Date.UTC(2026, 11, 8, 12, 20) },
    { ...outside, body: '', e2ee: 'e1.bad', writtenAt: Date.UTC(2026, 11, 8, 12, 10) },
    { ...outside, body: 'meet at 5', writtenAt: Date.UTC(2026, 11, 8, 12, 0) },
  ];
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(versions)));
  vi.stubGlobal('fetch', fetchMock);
  // The opener every answer goes through; here it opens one envelope and fails the other, as the real one would.
  const opener = vi.fn(async (data: unknown) => {
    for (const version of data as MessageVersion[])
      if (version.e2ee === 'e1.good') Object.assign(version, { body: 'meet at 6', sealed: 'ok' });
      else if (version.e2ee) Object.assign(version, { body: 'broken', sealed: 'broken' });
  });
  setResponseOpener(opener);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EditedButton message={message} />
    </QueryClientProvider>,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Edited. Show edit history' }));
  expect(await screen.findByRole('dialog', { name: 'Edit history' })).toBeTruthy();
  await waitFor(() => expect(screen.getByText('meet at 6')).toBeTruthy());
  expect(fetchMock).toHaveBeenCalledWith('/api/messages/m1/edits', expect.anything());
  expect(opener).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Can't open this version")).toBeTruthy();
  expect(screen.queryByText('broken')).toBeNull();
  expect(screen.getByText('meet at 5')).toBeTruthy();
  // Only earlier versions: the current text stays in the chat.
  expect(screen.queryByText('meet at 7')).toBeNull();
  expect(screen.getAllByRole('listitem')).toHaveLength(3);
  expect(screen.getByText(new Date(Date.UTC(2026, 11, 8, 12, 0)).toLocaleString())).toBeTruthy();
});

test('a message with no kept versions says so', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('[]')),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EditedButton message={message} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Edited. Show edit history' }));
  expect(await screen.findByText('No earlier versions of this message are kept.')).toBeTruthy();
});
