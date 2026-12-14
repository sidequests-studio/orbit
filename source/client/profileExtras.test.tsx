// @vitest-environment jsdom
// 0.81 (Day 1, gap day): pronouns, mutuals and the private note on a profile card; Delete my account.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import type { Bootstrap, Server, User } from '../shared/types';

const calls = vi.hoisted(() => ({
  api: vi.fn(async (path: string) =>
    path.endsWith('/mutuals')
      ? { serverIds: ['s1'], friendIds: ['dan'] }
      : path.endsWith('/note')
        ? { note: 'Met at chess' }
        : { games: [] },
  ),
  put: vi.fn(async (_path: string, body: unknown) => body),
  post: vi.fn(async () => ({ ok: true })),
}));
vi.mock('./api', async (original) => ({ ...(await original<typeof import('./api')>()), ...calls }));
vi.mock('./overlays', async (original) => ({
  ...(await original<typeof import('./overlays')>()),
  confirmAction: vi.fn(async () => true),
}));

import { DeleteAccount } from './DeleteAccount';
import { OverlayHost, openProfile, useOverlays } from './overlays';
import { useUI } from './store';

const person = (id: string, extra: Partial<User> = {}) =>
  ({
    id,
    username: id,
    displayName: id.toUpperCase(),
    bio: '',
    status: 'online',
    avatarUrl: null,
    bannerUrl: null,
    activityText: '',
    activityExpiresAt: null,
    createdAt: 1,
    ...extra,
  }) as User;
const me = person('me', { pronouns: 'they/them' });
const ben = person('ben', { pronouns: 'he/him' });
const dan = person('dan');
const server = (id: string, name: string, ownerId: string) =>
  ({
    id,
    name,
    ownerId,
    role: ownerId === 'me' ? 'owner' : 'member',
    roles: [],
    channels: [],
  }) as unknown as Server;
const servers = [server('s1', 'Chess club', 'ben'), server('s2', 'Book club', 'me')];
const wrap = (node: ReactNode) =>
  render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>);
const card = (features: string[], who: User) => {
  wrap(
    <OverlayHost
      users={[me, ben, dan]}
      me={me}
      presence={new Set()}
      servers={servers}
      features={features}
      onMessage={vi.fn()}
      onEditProfile={vi.fn()}
      userMenu={() => []}
    />,
  );
  act(() => openProfile(who));
};
const askedFor = (part: string) => calls.api.mock.calls.some(([path]) => path.endsWith(part));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  act(() => useOverlays.setState({ profile: null }));
});

test('someone else’s card shows pronouns, mutuals and a private note that saves as you type', async () => {
  card(['profile-extras'], ben);
  expect(await screen.findByText('he/him')).toBeTruthy();
  expect(await screen.findByText('Mutual servers (1)')).toBeTruthy();
  expect(screen.getByText('Mutual friends (1)')).toBeTruthy();
  expect(screen.getByText('Only you can see this.')).toBeTruthy();
  const note = await screen.findByDisplayValue('Met at chess');
  fireEvent.change(note, { target: { value: 'Met at chess club' } });
  fireEvent.change(note, { target: { value: 'Met at chess club, plays e4' } });
  await waitFor(() =>
    expect(calls.put).toHaveBeenCalledWith('/users/ben/note', { note: 'Met at chess club, plays e4' }),
  );
  expect(calls.put).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByText('DAN'));
  expect(useOverlays.getState().profile?.id).toBe('dan');
  fireEvent.click(await screen.findByText('Chess club'));
  expect(useUI.getState().activeServerId).toBe('s1');
  expect(useOverlays.getState().profile).toBeNull();
});

test('your own card has pronouns but no mutuals or note, and an older host shows neither', async () => {
  card(['profile-extras'], me);
  expect(await screen.findByText('they/them')).toBeTruthy();
  expect(screen.queryByText(/Mutual servers/)).toBeNull();
  expect(screen.queryByText('Only you can see this.')).toBeNull();
  expect(askedFor('/mutuals') || askedFor('/note')).toBe(false);
  cleanup();

  card([], ben);
  expect(await screen.findByText('he/him')).toBeTruthy();
  expect(screen.queryByText(/Mutual servers/)).toBeNull();
  expect(askedFor('/mutuals') || askedFor('/note')).toBe(false);
});

const data = (extra: Partial<Bootstrap>) => ({ me, servers: [], ...extra }) as unknown as Bootstrap;

test('Delete my account asks for the password, then signs out', async () => {
  const onDeleted = vi.fn();
  wrap(<DeleteAccount data={data({})} onDeleted={onDeleted} />);
  const button = screen.getByRole('button', { name: 'Delete my account' }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  expect(screen.getByText(/Messages you sent stay/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('YOUR PASSWORD'), { target: { value: 'secret-password' } });
  fireEvent.click(button);
  await waitFor(() => expect(onDeleted).toHaveBeenCalled());
  expect(calls.post).toHaveBeenCalledWith(
    '/account/delete',
    { password: 'secret-password' },
    { 'X-Nexus-Account': 'me' },
  );
});

test('Delete my account lists the servers you own first, and isn’t offered to whoever runs the host', () => {
  wrap(<DeleteAccount data={data({ servers })} onDeleted={vi.fn()} />);
  expect(screen.getByText(/can’t hand a server to someone else yet/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('YOUR PASSWORD'), { target: { value: 'secret-password' } });
  expect((screen.getByRole('button', { name: 'Delete my account' }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Open Book club' }));
  expect(useUI.getState().activeServerId).toBe('s2');
  cleanup();

  wrap(<DeleteAccount data={data({ owner: true })} onDeleted={vi.fn()} />);
  expect(screen.getByText(/You run this server/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Delete my account' })).toBeNull();
});
