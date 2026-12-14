// @vitest-environment jsdom
// 0.81 (Day 1, bot builder): Server settings → Bots lists and saves bots.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { ServerBot } from '../shared/bots';
import type { Server } from '../shared/types';

const greeter: ServerBot = {
  id: 'b1',
  name: 'Greeter',
  enabled: true,
  trigger: 'join',
  keywords: [],
  channelIds: [],
  scheduleTime: null,
  scheduleDays: [],
  timeZone: null,
  postChannelId: 'c1',
  postText: 'Welcome {user}!',
  roleId: null,
};
const api = vi.fn(async () => [greeter]);
const put = vi.fn(async () => ({}));
const post = vi.fn(async () => ({}));
vi.mock('./api', () => ({
  api: () => api(),
  put: (...args: unknown[]) => put(...(args as [])),
  post: (...args: unknown[]) => post(...(args as [])),
  remove: vi.fn(),
}));
vi.mock('./overlays', () => ({ confirmAction: vi.fn(async () => true), openProfile: vi.fn() }));
import { BotSettings } from './bots';
import { FeaturesContext } from './workspace/shared';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

// 0.81 (release): how a bot's post shows in the chat is in release081.test.tsx (the real message row).
const server = {
  id: 's1',
  role: 'owner',
  channels: [
    { id: 'c1', name: 'general', type: 'text' },
    { id: 'v1', name: 'talk', type: 'voice' },
  ],
  roles: [{ id: 'r1', name: 'Members' }],
} as unknown as Server;

const settings = (features: string[], role = 'owner') =>
  render(
    <FeaturesContext.Provider value={features}>
      <BotSettings server={{ ...server, role } as Server} onChanged={() => {}} />
    </FeaturesContext.Provider>,
  );

test('Bots shows only on hosts with bots, and only to owners and admins', () => {
  settings([]);
  expect(screen.queryByRole('heading', { name: 'Bots' })).toBeNull();
  settings(['bots'], 'member');
  expect(screen.queryByRole('heading', { name: 'Bots' })).toBeNull();
  expect(api).not.toHaveBeenCalled();
});

test('lists bots, switches one off, and a new schedule bot is saved with this computer’s time zone', async () => {
  settings(['bots']);
  expect(await screen.findByText('When someone joins: posts in #general')).toBeTruthy();

  fireEvent.click(screen.getByRole('switch', { name: 'Greeter' }));
  await vi.waitFor(() => expect(put).toHaveBeenCalled());
  const [path, body] = put.mock.calls[0] as unknown as [string, Record<string, unknown>];
  expect(path).toBe('/servers/s1/bots/b1');
  expect(body).toMatchObject({ name: 'Greeter', enabled: false });
  expect(body).not.toHaveProperty('id');

  fireEvent.click(await screen.findByRole('button', { name: 'New bot' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'NAME' }), { target: { value: 'Morning' } });
  fireEvent.click(screen.getByRole('radio', { name: 'On a schedule' }));
  // A schedule has no person to give a role to; voice channels can't be posted in.
  expect(screen.queryByText('AND/OR GIVE A ROLE')).toBeNull();
  expect(screen.queryByRole('option', { name: '#talk' })).toBeNull();
  fireEvent.change(screen.getByRole('combobox', { name: 'THEN POST A MESSAGE IN' }), {
    target: { value: 'c1' },
  });
  fireEvent.change(screen.getByRole('textbox', { name: 'MESSAGE' }), {
    target: { value: 'Good morning {user}' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save bot' }));
  await vi.waitFor(() => expect(post).toHaveBeenCalled());
  expect(post.mock.calls[0]).toEqual([
    '/servers/s1/bots',
    expect.objectContaining({
      name: 'Morning',
      trigger: 'schedule',
      scheduleTime: '09:00',
      postChannelId: 'c1',
      postText: 'Good morning {user}',
      roleId: null,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }),
  ]);
});
