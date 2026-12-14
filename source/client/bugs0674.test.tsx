// @vitest-environment jsdom
// 0.67.4: Delete / Delete all for problem reports, the call bar without its ^ arrows, the whiteboard open to all.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';
import type { Socket } from 'socket.io-client';
import type { User } from '../shared/types';

const api = vi.hoisted(() => ({
  api: vi.fn(async () => ({
    reports: [
      { id: 'r1', from: { username: 'bo', displayName: 'Bo' }, text: 'one', picture: false, createdAt: 1 },
      { id: 'r2', from: { username: 'cy', displayName: 'Cy' }, text: 'two', picture: false, createdAt: 2 },
    ],
  })),
  remove: vi.fn(async () => ({ ok: true })),
}));
vi.mock('./api', async (original) => ({ ...(await original<typeof import('./api')>()), ...api }));

import { CallView } from './CallView';
import { OverlayHost } from './overlays';
import { ProblemReports } from './problemReport';
import type { HybridCall } from './useHybridCall';
import { Whiteboard } from './Whiteboard';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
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
const reports = (props: { owner: boolean; canDelete?: boolean }) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ProblemReports {...props} />
    </QueryClientProvider>,
  );

test('a publisher deletes one report or, after a second press, all of them', async () => {
  reports({ owner: false, canDelete: true });
  const all = await screen.findByRole('button', { name: /Delete all \(2\)/ });
  fireEvent.click(all);
  expect(api.remove).not.toHaveBeenCalled();
  expect(all.textContent).toContain('Delete all 2? Click again');
  fireEvent.click(all);
  await waitFor(() => expect(api.remove).toHaveBeenCalledWith('/problem-reports'));
  fireEvent.click(screen.getByRole('button', { name: 'Delete the report from Bo' }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete the report from Bo' }));
  await waitFor(() => expect(api.remove).toHaveBeenCalledWith('/problem-reports/r1'));
});

test('someone who only reads the reports gets no Delete buttons', async () => {
  reports({ owner: false });
  await screen.findByText('one');
  expect(screen.queryByRole('button', { name: /Delete/ })).toBeNull();
});

const callBar = () => {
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
      <CallView call={call} me={me} users={[me]} layout="stage" title="Orbit" onLeave={() => {}} />
      {host}
    </>,
  );
};

test('the call bar has no ^ arrows; their menus open from More options', () => {
  // A desktop browser: it can share a screen.
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia: vi.fn() } });
  callBar();
  const bar = screen.getByRole('toolbar', { name: 'Call controls' });
  expect(bar.querySelector('[aria-haspopup="menu"]:not([title="More options"])')).toBeNull();
  fireEvent.click(screen.getByTitle('More options'));
  for (const name of ['Microphone', 'Audio output', 'Camera', 'Screen share'])
    expect(screen.getByRole('menuitem', { name }).getAttribute('aria-haspopup')).toBe('menu');
  fireEvent.click(screen.getByRole('menuitem', { name: 'Screen share' }));
  expect(screen.getByText('Stream quality')).toBeTruthy();
  Reflect.deleteProperty(navigator, 'mediaDevices');
});

// 1.0.1: an iPhone can't share its screen, so More options doesn't offer it (it only showed the stream quality).
test('a device that cannot share a screen gets no Screen share in More options', () => {
  callBar();
  fireEvent.click(screen.getByTitle('More options'));
  expect(screen.getByRole('menuitem', { name: 'Camera' })).toBeTruthy();
  expect(screen.queryByRole('menuitem', { name: 'Screen share' })).toBeNull();
});

test('on a host that says the board is open, everyone gets the pen without asking', async () => {
  const handlers = new Map<string, (value: unknown) => void>();
  const socket = {
    emit: vi.fn((name: string, _scope: unknown, reply?: (value: unknown) => void) => {
      if (name === 'board:join')
        reply?.({ strokes: [], moderator: false, open: true, drawers: [], requests: [] });
    }),
    on: vi.fn((name: string, handler: (value: unknown) => void) => handlers.set(name, handler)),
    off: vi.fn(),
  } as unknown as Socket;
  await act(async () => {
    render(
      <Whiteboard
        socket={socket}
        scope={{ type: 'conversation', id: 'c1' }}
        title="Chat"
        me={me}
        users={[me]}
        open
        onOpenChange={() => {}}
        notify={() => {}}
      />,
    );
  });
  expect(screen.getByRole('button', { name: /Pen/, hidden: true })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Request to draw/, hidden: true })).toBeNull();
  // Clearing the board stays with moderators.
  expect(screen.queryByRole('button', { name: /Clear/, hidden: true })).toBeNull();
});
