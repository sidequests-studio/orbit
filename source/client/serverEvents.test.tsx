// @vitest-environment jsdom
// 0.81 (release): the Events entry counts what's coming up; the list groups events by now, upcoming and past, in the
// reader's own time, with where and who's interested; "Interested" toggles; an event opens its own view.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';
import type { ServerEvent } from '../shared/serverEvents';
import type { Server } from '../shared/types';

const now = Date.now();
const event = (patch: Partial<ServerEvent>): ServerEvent => ({
  id: 'e',
  serverId: 's1',
  title: 'Event',
  description: '',
  startsAt: now + 86_400_000,
  endsAt: null,
  channelId: 'v1',
  place: null,
  createdBy: 'u-owner',
  interestedIds: [],
  ...patch,
});
const events = [
  event({ id: 'e-past', title: 'Old quiz', startsAt: now - 86_400_000, endsAt: now - 80_000_000 }),
  event({ id: 'e-live', title: 'Raid', startsAt: now - 30 * 60_000, interestedIds: ['u-amy', 'u-me'] }),
  event({
    id: 'e-next',
    title: 'Picnic',
    description: 'Bring food',
    channelId: null,
    place: 'The park',
    interestedIds: ['u-amy'],
  }),
];
const api = vi.fn(async () => events);
const put = vi.fn(async () => ({}));
vi.mock('./api', () => ({
  api: () => api(),
  put: (...args: unknown[]) => put(...(args as [])),
  post: vi.fn(async () => ({})),
  remove: vi.fn(async () => ({})),
}));
vi.mock('./overlays', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./overlays')>()),
  confirmAction: vi.fn(async () => true),
}));
import { ServerEventsEntry, useEventsOpen, whenText } from './serverEvents';
import { FeaturesContext } from './workspace/shared';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useEventsOpen.setState({ serverId: null, eventId: null });
});

const server = {
  id: 's1',
  name: 'Club',
  role: 'member',
  channels: [
    { id: 'c1', name: 'general', type: 'text' },
    { id: 'v1', name: 'Lounge', type: 'voice' },
  ],
  roles: [{ id: 'r1', name: 'Planners', events: true, memberIds: ['u-planner'] }],
} as unknown as Server;

function show(features: string[], patch: Partial<Server> = {}, meId = 'u-me') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['bootstrap'], {
    me: { id: meId },
    users: [
      { id: 'u-amy', displayName: 'Amy' },
      { id: 'u-me', displayName: 'Me' },
    ],
  });
  return render(
    <QueryClientProvider client={client}>
      <FeaturesContext.Provider value={features}>
        <ServerEventsEntry server={{ ...server, ...patch } as Server} />
      </FeaturesContext.Provider>
    </QueryClientProvider>,
  );
}

test('the Events entry shows only on hosts with events, with how many are coming up', async () => {
  show([]);
  expect(screen.queryByRole('button', { name: /Events/ })).toBeNull();
  cleanup();
  show(['server-events']);
  expect(await screen.findByRole('button', { name: 'Events, 2 coming up' })).toBeTruthy();
});

test('the list: happening now, upcoming and past, when in local time, where, who’s interested, and the toggle', async () => {
  show(['server-events']);
  fireEvent.click(await screen.findByRole('button', { name: 'Events, 2 coming up' }));
  const live = screen.getByRole('region', { name: 'Happening now' });
  const upcoming = screen.getByRole('region', { name: 'Upcoming' });
  const past = screen.getByRole('region', { name: 'Past' });
  expect(within(live).getByText('Raid')).toBeTruthy();
  expect(within(live).getAllByText('Happening now').length).toBeGreaterThan(0);
  expect(within(live).getByText('Lounge')).toBeTruthy();
  expect(within(live).getByText('2 interested')).toBeTruthy();
  expect(within(upcoming).getByText('Picnic')).toBeTruthy();
  expect(within(upcoming).getByText('The park')).toBeTruthy();
  expect(within(upcoming).getByText(whenText(events[2]))).toBeTruthy();
  expect(within(past).getByText('Old quiz')).toBeTruthy();
  // Past events can't be marked any more; a plain member plans nothing.
  expect(within(past).queryByRole('button', { name: /Interested/ })).toBeNull();
  expect(screen.queryByRole('button', { name: 'New event' })).toBeNull();

  const raid = within(live).getByRole('button', { name: 'Interested in Raid' });
  expect(raid.getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(raid);
  expect(put).toHaveBeenCalledWith('/servers/s1/events/e-live/interest', { interested: false });
  const picnic = within(upcoming).getByRole('button', { name: 'Interested in Picnic' });
  expect(picnic.getAttribute('aria-pressed')).toBe('false');
});

test('an event opens its own view with the details and the people interested', async () => {
  show(['server-events']);
  fireEvent.click(await screen.findByRole('button', { name: 'Events, 2 coming up' }));
  fireEvent.click(screen.getByRole('button', { name: /^Picnic/ }));
  expect(screen.getByText('Bring food')).toBeTruthy();
  expect(screen.getByText('Interested (1)')).toBeTruthy();
  expect(screen.getByText('Amy')).toBeTruthy();
  // A member who didn't make it can't change it.
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'All events' }));
  expect(screen.getByRole('region', { name: 'Upcoming' })).toBeTruthy();
});

test('owners, admins and roles with “Can make events” get the editor, which says the details aren’t encrypted', async () => {
  show(['server-events'], {}, 'u-planner');
  fireEvent.click(await screen.findByRole('button', { name: 'Events, 2 coming up' }));
  fireEvent.click(screen.getByRole('button', { name: 'New event' }));
  expect(screen.getByRole('form', { name: 'New event' })).toBeTruthy();
  expect(screen.getByText('Event details aren’t end-to-end encrypted.')).toBeTruthy();
  expect(screen.getByText('Give the event a name.')).toBeTruthy();
});
