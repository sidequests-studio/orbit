// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { Message, User } from '../shared/types';
import { PollCard } from './Polls';

const posted = vi.hoisted(() => [] as string[]);
vi.mock('./api', () => ({
  post: vi.fn(async (_path: string, body: { emoji: string }) => {
    posted.push(body.emoji);
    return {};
  }),
}));
vi.mock('./e2ee', () => ({ editMessage: vi.fn() }));

afterEach(() => {
  cleanup();
  posted.length = 0;
});

const me = { id: 'me', displayName: 'Me' } as User;
const pollMessage = (reactions: Message['reactions']) =>
  ({ id: 'poll-1', author: { id: 'host', displayName: 'Host' }, reactions }) as unknown as Message;

// 0.81.1 (security): hosts refuse a second answer in a single-choice poll, so the old vote goes back first.
test('changing a single-choice vote takes the old one back before giving the new one', async () => {
  render(
    <PollCard
      poll={{ title: 'Pizza?', choices: ['Yes', 'No'], multiple: false, endsAt: null }}
      message={pollMessage([{ emoji: '1️⃣', count: 1, mine: true, userIds: ['me'] }])}
      canVote
      meId={me.id}
      users={[me]}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: /No/ }));
  await waitFor(() => expect(posted).toEqual(['1️⃣', '2️⃣']));
});

test('a multiple-choice vote only adds the new one', async () => {
  render(
    <PollCard
      poll={{ title: 'Toppings?', choices: ['Cheese', 'Ham'], multiple: true, endsAt: null }}
      message={pollMessage([{ emoji: '1️⃣', count: 1, mine: true, userIds: ['me'] }])}
      canVote
      meId={me.id}
      users={[me]}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: /Ham/ }));
  await waitFor(() => expect(posted).toEqual(['2️⃣']));
});

// 0.81.1 (security): the host names voters unless a sealed poll's outside copy says anonymous, and its author writes
// that copy. One that is missing or disagrees with the poll we opened turns voting off.
test.each([
  ['says it is not anonymous', { anonymous: false, endsAt: null, choices: 2 }],
  ['has another number of choices', { anonymous: true, endsAt: null, choices: 3 }],
  ['is missing', undefined],
])('a sealed poll whose outside copy %s can’t be voted in', (_case, outside) => {
  render(
    <PollCard
      poll={{ title: 'Secret?', choices: ['Yes', 'No'], multiple: false, anonymous: true, endsAt: null }}
      message={{ ...pollMessage([]), e2ee: 'sealed', e2eePoll: outside }}
      canVote
      meId={me.id}
      users={[me]}
    />,
  );
  expect(screen.getByRole<HTMLButtonElement>('button', { name: /Yes/ }).disabled).toBe(true);
  expect(screen.getByText('This poll’s details don’t match, so voting is off.')).toBeTruthy();
});

test('a sealed poll whose outside copy matches can be voted in', async () => {
  render(
    <PollCard
      poll={{ title: 'Secret?', choices: ['Yes', 'No'], multiple: false, anonymous: true, endsAt: null }}
      message={{ ...pollMessage([]), e2ee: 'sealed', e2eePoll: { anonymous: true, endsAt: null, choices: 2 } }}
      canVote
      meId={me.id}
      users={[me]}
    />,
  );
  expect(screen.queryByText('This poll’s details don’t match, so voting is off.')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Yes/ }));
  await waitFor(() => expect(posted).toEqual(['1️⃣']));
});
